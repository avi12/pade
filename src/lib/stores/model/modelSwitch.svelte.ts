// Applying a model / effort picked from a tab to its running session (SoC: the
// decision and its state live here; the shell supplies the actions it owns).
//
// Claude switches in place - even mid-turn - through the backend's typed
// commands (`agent_apply_model`). Every other agent can only take a new model
// at launch, so its session is relaunched on its own conversation with the
// choice as launch flags the moment it is quiet: idle, and no background work
// it is still waiting on. Either way the pick applies to this session alone.
// An agent that can't resume its conversation keeps it: the pick waits for
// the session's next launch.
//
// It must not collide with an auto-handoff: the handoff scan holds back while a
// switch is being applied (`isModelSwitchApplying`), and a pick made while a
// handoff is already under way is kept for the successor instead of being
// typed into a session that is about to end (`choiceForSuccessor`).

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { agentReportsBusy, whenAgentSettled } from "@/lib/stores/agent/agentActivity.svelte";
import { whenSessionIdle, whenSessionStarted } from "@/lib/stores/session/sessions.svelte";
import { SwitchOutcome } from "@/lib/types/agent";
import type { AgentSession, ModelChoice } from "@/lib/types/agent";
import { createKeyedInFlight } from "@/lib/util/async/keyed-in-flight";
import { createKeyCounter } from "@/lib/util/data/key-counter";

/** What a pending switch is waiting for, as the menu tells it. */
export const SwitchWait = {
  APPLYING: "applying",
  QUIET: "quiet",
  SUCCESSOR: "successor"
} as const;
export type SwitchWait = (typeof SwitchWait)[keyof typeof SwitchWait];

interface PendingModelSwitch {
  choice: ModelChoice;
  waitingFor: SwitchWait;
}

const pendingBySession = new SvelteMap<string, PendingModelSwitch>();
const applyingSessions = new SvelteSet<string>();
/** Who waits for each session's switch to finish applying. */
const appliedWaiters = new SvelteMap<string, (() => void)[]>();

function endApplying(id: string) {
  applyingSessions.delete(id);
  for (const resolve of appliedWaiters.get(id) ?? []) {
    resolve();
  }

  appliedWaiters.delete(id);
}

registerSessionState({
  key: SessionStateKey.enum.modelSwitch,
  state: {
    forget(id) {
      pendingBySession.delete(id);
      endApplying(id);
    }
  }
});

export function pendingModelSwitch(id: string) {
  return pendingBySession.get(id) ?? null;
}

/** The handoff scan holds back meanwhile, so the two never type over each other. */
export function isModelSwitchApplying(id: string) {
  return applyingSessions.has(id);
}

/** Resolves once the session's switch has finished applying - at once when
 *  none is. Input typed meanwhile waits on it, so it never lands inside the
 *  commands the switch types. */
export async function whenModelSwitchApplied(id: string) {
  if (!applyingSessions.has(id)) {
    return;
  }

  await new Promise<void>(resolve => {
    appliedWaiters.set(id, [...(appliedWaiters.get(id) ?? []), resolve]);
  });
}

/** The choice a successor should launch with: one still pending (never applied
 *  to the session being handed off) laid over the one it already ran. */
export function choiceForSuccessor(session: AgentSession) {
  const pending = pendingBySession.get(session.id)?.choice;
  pendingBySession.delete(session.id);

  if (pending === undefined) {
    return session.modelChoice;
  }

  return {
    ...session.modelChoice,
    ...pending
  };
}

/** What the shell does on the switcher's behalf. */
export interface ModelSwitchHost {
  isHandingOff: (id: string) => boolean;
  /** Remember the choice on the session, so every later launch of it (a
   *  restart, a reattach) keeps running it. */
  rememberChoice: (options: { id: string; choice: ModelChoice }) => void;
  /** Relaunch the session on its own conversation (it launches with the
   *  remembered choice). Resolves once the relaunch has been started. */
  relaunch: (id: string) => Promise<void>;
  isOpen: (id: string) => boolean;
  /** Tell the user a switch failed, or waits for the next launch. */
  report: (message: string) => void;
}

/** The first moment a relaunch can't cut anything off: idle, with no
 *  background work the agent still waits on. */
async function untilQuiet(id: string) {
  await whenSessionIdle({ id });
  while (agentReportsBusy(id)) {
    await whenAgentSettled(id);
    await whenSessionIdle({ id });
  }
}

export function createModelSwitcher(host: ModelSwitchHost) {
  /** The one switch running per session; a later pick joins it instead of
   *  starting a second one. */
  const runningSwitches = createKeyedInFlight<string, void>();
  /** Bumped by every pick, so a run can tell a newer pick replaced its own. */
  const pickGenerations = createKeyCounter<string>();

  function setPending({ id, choice, waitingFor }: { id: string; choice: ModelChoice; waitingFor: SwitchWait }) {
    pendingBySession.set(id, {
      choice,
      waitingFor
    });
  }

  async function relaunchWhenQuiet({ session, isLatestPick }: { session: AgentSession; isLatestPick: () => boolean }) {
    await untilQuiet(session.id);

    const isStillRelaunchable = isLatestPick() && host.isOpen(session.id) && !host.isHandingOff(session.id);
    if (!isStillRelaunchable) {
      return;
    }

    await host.relaunch(session.id);
  }

  async function apply({
    session,
    choice,
    isLatestPick
  }: {
    session: AgentSession;
    choice: ModelChoice;
    isLatestPick: () => boolean;
  }) {
    const conversationId = session.conversationId;
    if (conversationId === undefined) {
      return;
    }

    const outcome = await sendMessage(Command.AGENT_APPLY_MODEL, {
      sessionId: session.id,
      command: session.agent.command,
      conversationId,
      choice
    });
    if (!isLatestPick()) {
      return;
    }

    host.rememberChoice({
      id: session.id,
      choice
    });

    if (outcome === SwitchOutcome.enum.applied) {
      return;
    }

    if (outcome === SwitchOutcome.enum.nextLaunch) {
      host.report(`${session.agent.label} can't resume this chat, so the new model starts with its next session`);
      return;
    }

    setPending({
      id: session.id,
      choice,
      waitingFor: SwitchWait.QUIET
    });
    await relaunchWhenQuiet({
      session,
      isLatestPick
    });
  }

  /** Apply the session's pending pick, then any pick made meanwhile, one at a
   *  time, until the newest one has landed. */
  async function applyPendingPicks(session: AgentSession) {
    const id = session.id;
    applyingSessions.add(id);
    try {
      for (;;) {
        const pending = pendingBySession.get(id);
        const isApplicable = pending !== undefined && pending.waitingFor !== SwitchWait.SUCCESSOR && host.isOpen(id);
        if (!isApplicable) {
          return;
        }

        const generation = pickGenerations.count(id);
        function isLatestPick() {
          return pickGenerations.count(id) === generation;
        }

        try {
          await apply({
            session,
            choice: pending.choice,
            isLatestPick
          });
        } catch (error) {
          host.report(`Couldn't switch ${session.agent.label}'s model - ${String(error)}`);
        }

        if (isLatestPick()) {
          pendingBySession.delete(id);
          return;
        }
      }
    } finally {
      endApplying(id);
      endRun(id);
    }
  }

  /** Forgets the run in the same step that decided it is over, so a pick
   *  arriving after that starts a new run instead of joining a finished one. */
  function endRun(id: string) {
    runningSwitches.forget(id);
    pickGenerations.forget(id);
  }

  async function runSwitch(session: AgentSession) {
    await whenSessionStarted(session.id);

    if (!host.isOpen(session.id)) {
      pendingBySession.delete(session.id);
      endRun(session.id);
      return;
    }

    await applyPendingPicks(session);
  }

  /** Switch `session` to a picked model and/or effort - merged over a switch
   *  still pending, so a model then an effort picked quickly land together. */
  async function request({ session, choice }: { session: AgentSession; choice: ModelChoice }) {
    const merged: ModelChoice = {
      ...pendingBySession.get(session.id)?.choice,
      ...choice
    };
    if (host.isHandingOff(session.id)) {
      setPending({
        id: session.id,
        choice: merged,
        waitingFor: SwitchWait.SUCCESSOR
      });
      return;
    }

    setPending({
      id: session.id,
      choice: merged,
      waitingFor: SwitchWait.APPLYING
    });
    pickGenerations.increment(session.id);
    // A session picked while it is still starting up (the default changed right
    // after it opened): a relaunch takes the choice from here on, and the
    // commands wait until the agent takes input, or they are lost.
    host.rememberChoice({
      id: session.id,
      choice: merged
    });

    await runningSwitches.join({
      key: session.id,
      start: () => runSwitch(session)
    });
  }

  return { request };
}
