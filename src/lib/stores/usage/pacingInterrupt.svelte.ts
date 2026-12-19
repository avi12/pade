// What pacing presses and types into an agent's terminal. A held session's turn
// is ended with the interrupt alone, and an agent with no holding hook has its
// running turn interrupted the same way (Esc, lib/agent/interrupt-keys). Only
// if sub agents still run after that - they would keep spending - is one brief
// line typed, asking it to stop them. The ones ended are named in the request
// that resumes the session (session-control/resume-request).

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { interruptKeys } from "@/lib/agent/interrupt-keys";
import type { KeyPress } from "@/lib/agent/interrupt-keys";
import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { backgroundAgentCount } from "@/lib/stores/agent/agentActivity.svelte";
import type { AgentSession } from "@/lib/types/agent";
import { RUNNING_SUBAGENT_MS, subagentsWrittenSince } from "@/lib/usage/pacing/session-control/measured-burn";
import { pauseRequest } from "@/lib/usage/pacing/session-control/resume-request";
import type { StoppedSubagent } from "@/lib/usage/pacing/session-control/resume-request";
import { isStillRunningAfterInterrupt } from "@/lib/usage/pacing/session-control/subagents-after-interrupt";
import { afterDelay } from "@/lib/util/async/delay";

/** How long the interrupt gets to end the sub agents before they are checked. */
const VERIFY_GRACE_MS = 15_000;
/** Between the keystrokes of one chord - each its own write, as a person types
 *  them, so the agent reads two keys and not one pasted burst. */
const KEYSTROKE_GAP_MS = 150;
/** Between presses of a shortcut pressed twice - well inside the agent's
 *  confirm window (OpenCode 5 s). */
const PRESS_GAP_MS = 600;

/** Each session's sub agents pacing ended, until its resume names them. */
const endedByPacing = new SvelteMap<string, readonly StoppedSubagent[]>();
/** The held sessions whose turn has subagents running in it. */
const heldInTurn = new SvelteSet<string>();

async function press({ id, keyPress }: { id: string; keyPress: KeyPress }) {
  for (let i = 0; i < keyPress.presses; i++) {
    if (i > 0) {
      await afterDelay(PRESS_GAP_MS);
    }

    for (const keystroke of keyPress.keystrokes) {
      await sendMessage(Command.PTY_WRITE, {
        id,
        data: keystroke
      });
      await afterDelay(KEYSTROKE_GAP_MS);
    }
  }
}

/** End a session's running turn with the interrupt alone. */
export async function interruptTurn(session: AgentSession) {
  const keys = await interruptKeys(session.agent.command);
  if (keys.interrupt === null) {
    return false;
  }

  await press({
    id: session.id,
    keyPress: keys.interrupt
  });
  return true;
}

/** Whether a session has a sub agent running: its own report of background
 *  agents, or a subagent's transcript was written lately - each alone misses
 *  some, and the interrupt alone leaves every one of them running. */
export async function hasRunningSubagents({
  session,
  hasBackgroundAgents
}: {
  session: AgentSession;
  hasBackgroundAgents: boolean;
}) {
  if (hasBackgroundAgents) {
    return true;
  }

  const running = await subagentsWrittenSince({
    session,
    since: Date.now() - RUNNING_SUBAGENT_MS
  });
  return running.length > 0;
}

/** Whether subagents run in the session's turn itself, which its screen doesn't
 *  count - remembered for the pause's note, since held ones write no more. */
export async function hasForegroundSubagents(session: AgentSession) {
  const isForeground =
    backgroundAgentCount(session.id) === 0 &&
    (await hasRunningSubagents({
      session,
      hasBackgroundAgents: false
    }));
  if (isForeground) {
    heldInTurn.add(session.id);
  } else {
    heldInTurn.delete(session.id);
  }

  return isForeground;
}

/** Whether a held session has subagents waiting with it, in the background or
 *  in its turn (reactive). */
export function hasHeldSubagents(id: string) {
  return backgroundAgentCount(id) > 0 || heldInTurn.has(id);
}

/** Drop what a session's pause ended: it was resumed, or it is gone. */
export function forgetEndedSubagents(id: string) {
  endedByPacing.delete(id);
  heldInTurn.delete(id);
}

/** The sub agents pacing ended since the session was last picked up, for the
 *  request that resumes it - each handed out once. */
export function takeStoppedSubagents(id: string) {
  const subagents = endedByPacing.get(id);
  forgetEndedSubagents(id);
  return {
    subagents: subagents ?? [],
    hasStoppedSubagents: subagents !== undefined
  };
}

/** Pause a session whose agent can't hold: interrupt its turn, then, only if
 *  sub agents still run, ask it to stop them. Resolves whether it asked. Never
 *  rejects. */
export async function interruptSession({
  session,
  until,
  hasBackgroundAgents,
  isStillPaused
}: {
  session: AgentSession;
  /** When the pause ends, as spoken in the request. */
  until: string;
  hasBackgroundAgents: () => boolean;
  /** Whether the same pause still stands. */
  isStillPaused: () => boolean;
}) {
  try {
    const running = await subagentsWrittenSince({
      session,
      since: Date.now() - RUNNING_SUBAGENT_MS
    });
    const hadSubagents = hasBackgroundAgents() || running.length > 0;
    const interruptedAt = Date.now();
    await interruptTurn(session);

    if (!hadSubagents) {
      return false;
    }

    // Ended by the interrupt or by the request after it, each is owed a restart.
    endedByPacing.set(
      session.id,
      running.map(({ id, description }) => ({
        id,
        description
      }))
    );
    await afterDelay(VERIFY_GRACE_MS);
    const isAskDue =
      isStillRunningAfterInterrupt({
        subagents: await subagentsWrittenSince({
          session,
          since: interruptedAt
        }),
        hasBackgroundAgents: hasBackgroundAgents(),
        interruptedAt
      }) && isStillPaused();
    if (!isAskDue) {
      return false;
    }

    await submitPastedPrompt({
      id: session.id,
      text: pauseRequest(until),
      wait: afterDelay
    });
    return true;
  } catch (error) {
    console.warn("pade: could not interrupt the session through its terminal", error);
    return false;
  }
}
