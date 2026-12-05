// AI session-naming state machine (SoC: cross-component state in lib/stores).
//
// Auto-naming is turned on per session, either by the tab's ✦ button or in bulk
// by the window's setting (lib/agent/ai-naming-scope decides that from the project and
// global preferences; the app shell applies it here). When on, the rules are:
//   1. generate immediately - but only while the agent is actively working;
//   2. refresh the name every 30s while it keeps working;
//   3. when it stops (goes idle or exits), generate one final name, then pause;
//   4. when work resumes, the 30s refresh restarts.
// Every generate is throttled to at most once per 30s per session, so a flurry of
// status edges - a quick stop/resume, or a status flicker while a long task runs -
// can never rename faster than that cadence (rule 3's stop-name is skipped when it
// falls within 30s of the last). The name is produced backend-side from the
// session's rolling transcript.

import { SvelteMap } from "svelte/reactivity";

import { type NamingPause, SessionNameKind } from "@/lib/ipc/domains/agent";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { clearSessionLabel, setSessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { pacingPause } from "@/lib/stores/usage/pacingPause.svelte";
import { SessionStatus } from "@/lib/types/agent";
import { isText } from "@/lib/zod-guard";

const REFRESH_MS = 30_000;
/** How often a spent allowance is asked after. */
const ALLOWANCE_CHECK_MS = 5 * 60_000;
type SessionNameReply = Awaited<ReturnType<typeof requestName>>;

function requestName(id: string) {
  return sendMessage(Command.SESSION_GENERATE_NAME, { id });
}
/** A session's `lastGeneratedAt` before its first name, so that one always runs. */
const NEVER_GENERATED = 0;

/** Sessions with auto-naming on → the agent command used to name them. */
const naming = new SvelteMap<string, string>();

/** Non-reactive per-session runtime: the refresh timer, last-seen status, and the
 *  time of the last name generated (to throttle every generate to the 30s cadence). */
interface Controller {
  timer?: ReturnType<typeof setInterval>;
  lastStatus: SessionStatus;
  lastGeneratedAt: number;
}
// Plain Map: timers/last-status are runtime bookkeeping, not reactive UI state.
const controllers = new SvelteMap<string, Controller>();

/** The session's controller when a name is due, or undefined while throttled:
 *  at most one name per 30s per session, whatever triggered it (toggle-on, the
 *  interval, or a stop edge). */
function dueController(id: string) {
  const controller = controllers.get(id);
  const isDue = controller !== undefined && Date.now() - controller.lastGeneratedAt >= REFRESH_MS;
  return isDue ? controller : undefined;
}

// Copilot's free chats used up: AI naming is off everywhere until they return.
// The choices themselves are kept, so each switch comes back as it was.
let pause = $state<NamingPause | null>(null);
const RETURN_CLOCK = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** Whether AI naming is switched off because Copilot's free chats are used up
 *  (reactive). */
export function isNamingUnavailable() {
  return pause !== null;
}

/** When AI naming comes back, as the end of a sentence (reactive). */
export function namingReturnText() {
  const returnsAt = pause?.returnsAt ?? null;
  return returnsAt === null ? "until they return" : `until ${RETURN_CLOCK.format(returnsAt)}`;
}

/** The pause in force, as the backend knows it - the one in memory when it
 *  can't be asked. Asking costs no chat. */
async function askPause() {
  try {
    return await sendMessage(Command.SESSION_NAMING_PAUSE);
  } catch (error) {
    console.warn("pade: could not ask whether AI naming is paused", error);
    return pause;
  }
}

/** Switch naming off everywhere if Copilot's free chats are used up, and wait
 *  for them. Several sessions can hear it at once; one wait is enough. */
async function noticePause() {
  const noticed = await askPause();
  if (noticed === null) {
    return false;
  }

  const isAlreadyWaiting = pause !== null;
  pause = noticed;
  for (const named of naming.keys()) {
    clearSessionLabel(named);
  }

  if (!isAlreadyWaiting) {
    awaitAllowance();
  }

  return true;
}

function awaitAllowance() {
  setTimeout(async () => {
    pause = await askPause();

    if (pause !== null) {
      awaitAllowance();
      return;
    }

    for (const [id, controller] of controllers) {
      controller.lastGeneratedAt = NEVER_GENERATED;

      if (sessionStatus(id) === SessionStatus.enum.working) {
        await generate(id);
      }
    }
  }, ALLOWANCE_CHECK_MS);
}

/** Label the session with a generated name, unless naming was toggled off while
 *  the request ran. */
async function applyGeneratedName({ id, reply }: { id: string; reply: SessionNameReply }) {
  const isNotAwaitingName = reply === null || !naming.has(id);
  if (isNotAwaitingName) {
    return;
  }

  if (reply.kind === SessionNameKind.enum.allowanceSpent) {
    await noticePause();
    return;
  }

  setSessionLabel({
    id,
    label: reply.name
  });
}

async function generate(id: string) {
  const controller = dueController(id);
  // A session pacing holds says nothing new, and each name costs one of the
  // day's few Copilot chats.
  const isSkipped = isNamingUnavailable() || !naming.has(id) || pacingPause(id) !== null;
  if (isSkipped || controller === undefined) {
    return;
  }

  // Stamp the time up front so a concurrent trigger during the in-flight request
  // can't slip a second one in.
  controller.lastGeneratedAt = Date.now();
  try {
    await applyGeneratedName({
      id,
      reply: await requestName(id)
    });
  } catch (error) {
    console.warn("pade: could not generate a session name, keeping the current one", error);
  }
}

/** Start naming a session with `agent`, as if it had never been named. */
function startNaming({ id, agent }: { id: string; agent: string }) {
  naming.set(id, agent);
  controllers.set(id, {
    lastStatus: sessionStatus(id),
    lastGeneratedAt: NEVER_GENERATED
  });
}

function stopRefresh(controller: Controller) {
  clearInterval(controller.timer);
  controller.timer = undefined;
}

/** Whether AI auto-naming is on for a session (reactive). */
export function isNaming(id: string) {
  return naming.has(id);
}

/** Turn auto-naming on or off for one session. Turning it on names immediately
 *  only while the agent is working (rule 1); the refresh and stop/continue
 *  handling live in the effect below. Turning it off clears the timer and keeps
 *  the last label. Idempotent, so re-applying the same setting is free. */
export function setNaming({ id, agent, isOn }: { id: string; agent: string; isOn: boolean }) {
  if (!isOn) {
    dropNaming(id);
    return;
  }

  if (naming.has(id)) {
    return;
  }

  startNaming({
    id,
    agent
  });

  if (sessionStatus(id) === SessionStatus.enum.working) {
    void generate(id);
  }
}

/** Flip auto-naming for one session - what the tab's ✦ button does. */
export function toggleNaming({ id, agent }: { id: string; agent: string }) {
  setNaming({
    id,
    agent,
    isOn: !naming.has(id)
  });
}

/** Apply the naming setting to every session the window holds, each under its
 *  own project's answer. This is deliberately a bulk assignment, not a default
 *  that per-tab ✦ toggles layer on top of: changing the setting is the user
 *  saying "these tabs", so it also overrules a tab they had flipped by hand. */
export function applyNamingToAll({
  sessions,
  isOnFor
}: {
  sessions: readonly {
    id: string;
    project: string;
    agent: {
      command: string;
    };
  }[];
  isOnFor: (project: string) => boolean;
}) {
  for (const session of sessions) {
    setNaming({
      id: session.id,
      agent: session.agent.command,
      isOn: isOnFor(session.project)
    });
  }
}

/** Carry a session's auto-naming toggle to the successor a handoff starts, so the
 *  ✦ toggle the user turned on survives instead of silently reverting to off. The
 *  successor's OWN agent command is stored (it can differ from the predecessor on
 *  a handoff crossover, e.g. Claude→Codex), and the old id's controller + refresh
 *  timer are released; the reconcile effect re-arms the timer for the new id on
 *  its next status tick. No-op when the old id wasn't naming. A restart re-key
 *  keeps the same agent, so the registration below carries it instead. */
export function transferNaming({ fromId, toId, agent }: { fromId: string; toId: string; agent: string }) {
  if (!naming.has(fromId)) {
    return;
  }

  dropNaming(fromId);
  startNaming({
    id: toId,
    agent
  });
}

/** Stop auto-naming for a session and release its timer. */
function dropNaming(id: string) {
  const controller = controllers.get(id);
  if (controller !== undefined) {
    stopRefresh(controller);
  }

  controllers.delete(id);
  naming.delete(id);
}

/** Run the 30s refresh while the session works, tear it down once it stops. */
function syncRefresh({ id, controller, isWorking }: { id: string; controller: Controller; isWorking: boolean }) {
  const isRefreshing = controller.timer !== undefined;
  if (isWorking === isRefreshing) {
    return;
  }

  if (isWorking) {
    controller.timer = setInterval(async () => {
      await generate(id);
    }, REFRESH_MS);
  } else {
    stopRefresh(controller);
  }
}

/** Bring one named session's refresh in line with its status, and fire one final
 *  name on the working→stopped edge. */
function reconcileNaming({ id, status }: { id: string; status: SessionStatus }) {
  const controller = controllers.get(id);
  if (controller === undefined) {
    return;
  }

  const isWorking = status === SessionStatus.enum.working;
  const hasBeenWorking = controller.lastStatus === SessionStatus.enum.working;
  syncRefresh({
    id,
    controller,
    isWorking
  });

  if (hasBeenWorking && !isWorking) {
    void generate(id);
  }

  controller.lastStatus = status;
}

// The ✦ toggle outlives a restart, a reload and a hand-off: what is kept is the
// agent command that names the session, saved only while naming is on.
registerSessionState({
  key: SessionStateKey.enum.naming,
  state: {
    forget: dropNaming,
    carry({ fromId, toId }) {
      const agent = naming.get(fromId);
      if (agent !== undefined) {
        startNaming({
          id: toId,
          agent
        });
      }
    },
    save: id => naming.get(id),
    restore({ id, saved }) {
      if (isText(saved)) {
        setNaming({
          id,
          agent: saved,
          isOn: true
        });
      }
    }
  }
});

// A restart finds a pause already running, with no chat spent to learn it.
async function resumePause() {
  await noticePause();
}

// Reconcile every named session against its live status. Re-runs whenever a
// named session's status changes - the status is read here, before anything can
// bail, so every named session stays a dependency of the effect.
$effect.root(() => {
  resumePause();
  $effect(() => {
    for (const id of naming.keys()) {
      reconcileNaming({
        id,
        status: sessionStatus(id)
      });
    }
  });
});
