// AI session-naming state machine (SoC: cross-component state in lib/stores).
//
// Auto-naming is turned on per session, either by the tab's ✦ button or in bulk
// by the window's setting (lib/agent/ai-naming-scope decides that from the project and
// global preferences; the app shell applies it here). Each name costs one of the
// day's few Copilot chats, so one is asked for only when it is due:
//   - an unnamed session, once it works;
//   - a named one, when what the person asks changes topic
//     (lib/session/naming/topic-change, which spends nothing to tell);
//   - the ✦ turned on by hand, always.
// A session is looked at every 30s while it works, and once when it stops. The name is produced backend-side from the session's
// rolling transcript.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { judgeTopic, NameBasis } from "@/lib/session/naming/topic-change";
import { clearSessionLabel, sessionLabel, setSessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { typedPrompts } from "@/lib/stores/session/typedPrompts.svelte";
import { pacingPause } from "@/lib/stores/usage/pacingPause.svelte";
import { type NamingPause, SessionNameKind, SessionStatus } from "@/lib/types/agent";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

const REFRESH_MS = 30_000;
/** How often a spent allowance is asked after. */
const ALLOWANCE_CHECK_MS = 5 * 60_000;
type SessionNameReply = Awaited<ReturnType<typeof requestName>>;

function requestName(id: string) {
  return sendMessage(Command.SESSION_GENERATE_NAME, { id });
}
/** A session's `lastGeneratedAt` before its first look, so that one always runs. */
const NEVER_GENERATED = 0;

/** What a session with auto-naming on is: its agent command, and the
 *  conversation whose log says what was asked. */
const Namer = z.object({
  agent: NonEmptyText,
  conversationId: z.string().optional()
});

type Namer = z.infer<typeof Namer>;

/** What outlives a restart. The bare command is how it was saved at first. */
const SavedNaming = z.union([
  Namer.extend({ basis: NameBasis.optional() }),
  NonEmptyText.transform(agent => ({
    agent,
    conversationId: undefined,
    basis: undefined
  }))
]);

/** Sessions with auto-naming on. */
const naming = new SvelteMap<string, Namer>();

/** Non-reactive per-session runtime: the refresh timer, last-seen status, the
 *  time of the last look (throttled to the 30s cadence) and what the current
 *  name stands for. */
interface Controller {
  timer?: ReturnType<typeof setInterval>;
  lastStatus: SessionStatus;
  lastGeneratedAt: number;
  basis?: NameBasis;
}
// Plain Map: timers/last-status are runtime bookkeeping, not reactive UI state.
const controllers = new SvelteMap<string, Controller>();

/** The session's controller when a look is due, or undefined while throttled:
 *  at most one per 30s per session, whatever triggered it (toggle-on, the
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
        await generate({ id });
      }
    }
  }, ALLOWANCE_CHECK_MS);
}

/** Label the session with a generated name, unless naming was toggled off while
 *  the request ran. */
async function applyGeneratedName({
  id,
  reply,
  controller,
  basis
}: {
  id: string;
  reply: SessionNameReply;
  controller: Controller;
  basis: NameBasis;
}) {
  const isNotAwaitingName = reply === null || !naming.has(id);
  if (isNotAwaitingName) {
    return;
  }

  if (reply.kind === SessionNameKind.enum.allowanceSpent) {
    await noticePause();
    return;
  }

  if (reply.kind === SessionNameKind.enum.unusable) {
    controller.basis = {
      ...basis,
      isUnusable: true
    };
    // No label changes, so this is what gets the state saved.
    const namer = naming.get(id);
    if (namer !== undefined) {
      naming.set(id, { ...namer });
    }

    return;
  }

  // Before the label: its change is what saves the session's state.
  controller.basis = basis;
  setSessionLabel({
    id,
    label: reply.name
  });
}

/** What the person asked: the agent's own log where PADE can read one, else
 *  what was typed into the pane - so every agent is renamed on a new topic. */
async function requestPrompts({ id, namer: { agent, conversationId } }: { id: string; namer: Namer }) {
  const logged =
    conversationId === undefined
      ? null
      : await sendMessage(Command.SESSION_USER_PROMPTS, {
          command: agent,
          conversationId
        });
  return logged ?? typedPrompts(id);
}

async function generate({ id, isForced = false }: { id: string; isForced?: boolean }) {
  const controller = dueController(id);
  const namer = naming.get(id);
  // A session pacing holds says nothing new.
  const isHeld = !isForced && pacingPause(id) !== null;
  const isSkipped = isNamingUnavailable() || isHeld || namer === undefined;
  if (isSkipped || controller === undefined) {
    return;
  }

  // Stamp the time up front so a concurrent trigger during the in-flight request
  // can't slip a second one in.
  controller.lastGeneratedAt = Date.now();
  // Naming turned off and on again, a restart or a fresh conversation replaces
  // the controller: an answer that lands after that belongs to a run that is over.
  function isCurrentRun() {
    return controllers.get(id) === controller;
  }

  try {
    // The dashboard's summaries spend the same chats.
    const isPaused = await noticePause();
    const isOver = isPaused || !isCurrentRun();
    if (isOver) {
      return;
    }

    const prompts = await requestPrompts({
      id,
      namer
    });
    if (!isCurrentRun()) {
      return;
    }

    const { isDue, basis } = judgeTopic({
      prompts,
      basis: controller.basis,
      label: sessionLabel(id),
      isForced
    });
    if (!isDue) {
      controller.basis = basis;
      return;
    }

    const reply = await requestName(id);
    if (!isCurrentRun()) {
      return;
    }

    await applyGeneratedName({
      id,
      reply,
      controller,
      basis
    });
  } catch (error) {
    console.warn("pade: could not generate a session name, keeping the current one", error);
  }
}

/** Start naming a session, as if it had never been looked at. */
function startNaming({
  id,
  agent,
  conversationId,
  basis
}: Namer & {
  id: string;
  basis?: NameBasis;
}) {
  naming.set(id, {
    agent,
    conversationId
  });
  controllers.set(id, {
    lastStatus: sessionStatus(id),
    lastGeneratedAt: NEVER_GENERATED,
    basis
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

/** Turn auto-naming on or off for one session. Turning it on looks at once
 *  only while the agent is working; the refresh and stop/continue handling live
 *  in the effect below. Turning it off clears the timer and keeps the last
 *  label. Idempotent, so re-applying the same setting is free. */
export function setNaming({
  id,
  agent,
  conversationId,
  isOn
}: Namer & {
  id: string;
  isOn: boolean;
}) {
  if (!isOn) {
    dropNaming(id);
    return;
  }

  const current = naming.get(id);
  if (current !== undefined) {
    // A choice saved without its conversation learns it from the live tab.
    if (current.conversationId === undefined && conversationId !== undefined) {
      naming.set(id, {
        ...current,
        conversationId
      });
    }

    return;
  }

  startNaming({
    id,
    agent,
    conversationId
  });

  if (sessionStatus(id) === SessionStatus.enum.working) {
    queueMicrotask(async () => await generate({ id }));
  }
}

/** Flip auto-naming for one session - what the tab's ✦ button does. Turning it
 *  on by hand names the session now, whatever its topic or status. */
export async function toggleNaming({ id, agent, conversationId }: Namer & { id: string }) {
  if (naming.has(id)) {
    dropNaming(id);
    return;
  }

  startNaming({
    id,
    agent,
    conversationId
  });
  await generate({
    id,
    isForced: true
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
    conversationId?: string;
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
      conversationId: session.conversationId,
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
export function transferNaming({
  fromId,
  toId,
  agent,
  conversationId
}: Namer & {
  fromId: string;
  toId: string;
}) {
  if (!naming.has(fromId)) {
    return;
  }

  dropNaming(fromId);
  startNaming({
    id: toId,
    agent,
    conversationId
  });
}

/** The conversation started over: the name goes, and the next look names the
 *  session afresh whatever came before. */
export function resetNaming(id: string) {
  clearSessionLabel(id);
  const controller = controllers.get(id);
  if (controller !== undefined) {
    controllers.set(id, {
      ...controller,
      basis: undefined,
      lastGeneratedAt: NEVER_GENERATED
    });
  }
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
      await generate({ id });
    }, REFRESH_MS);
  } else {
    stopRefresh(controller);
  }
}

/** Bring one named session's refresh in line with its status, and look once
 *  more on the working→stopped edge. */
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
    queueMicrotask(async () => await generate({ id }));
  }

  controller.lastStatus = status;
}

// The ✦ toggle outlives a restart, a reload and a hand-off, with what the
// current name stands for, saved only while naming is on.
registerSessionState({
  key: SessionStateKey.enum.naming,
  state: {
    forget: dropNaming,
    carry({ fromId, toId }) {
      const namer = naming.get(fromId);
      if (namer !== undefined) {
        startNaming({
          ...namer,
          id: toId,
          basis: controllers.get(fromId)?.basis
        });
      }
    },
    save(id) {
      const namer = naming.get(id);
      return (
        namer && {
          ...namer,
          basis: controllers.get(id)?.basis
        }
      );
    },
    restore({ id, saved }) {
      const parsed = SavedNaming.safeParse(saved);
      if (!parsed.success) {
        return;
      }

      startNaming({
        ...parsed.data,
        id
      });

      // Restored into a pause already learnt: the tab shows the agent's name.
      if (isNamingUnavailable()) {
        clearSessionLabel(id);
      }
    }
  }
});

// A restart finds a pause already running, with no chat spent to learn it.
queueMicrotask(async () => {
  await noticePause();
});

// Reconcile every named session against its live status. Re-runs whenever a
// named session's status changes - the status is read here, before anything can
// bail, so every named session stays a dependency of the effect.
$effect.root(() => {
  $effect(() => {
    for (const id of naming.keys()) {
      reconcileNaming({
        id,
        status: sessionStatus(id)
      });
    }
  });
});
