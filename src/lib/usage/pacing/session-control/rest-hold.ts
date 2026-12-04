// The decisions behind usage pacing's "pause, don't kill": an agent whose hook
// can hold has each tool call (the session's and every subagent's) held until
// the pause ends, however long, so nothing is stopped and nothing needs a
// "continue". The hook holds one call at most 55 minutes, then lets that one
// through and holds the next. Only an agent with no such hook is stopped
// (`terminal-stop`). Pure; lib/stores/usage/usagePacing runs them.

import type { InterruptKeys } from "@/lib/agent/interrupt-keys";

/** Whether a pause is taken by holding tool calls rather than stopping the
 *  session. */
export function canHoldRest(keys: Pick<InterruptKeys, "canHoldToolCalls"> | null) {
  return keys?.canHoldToolCalls === true;
}

/** The moment the hook is asked to hold until (epoch ms): a held rest's end, or
 *  a held stop's continue time. Null when nothing is held. */
export function heldRestUntil(
  state:
    | {
        isHeld: boolean;
        restUntil: number | null;
        continueAt: number;
      }
    | undefined
) {
  return state?.isHeld === true ? (state.restUntil ?? state.continueAt) : null;
}

/** How a pause reaches a session: its hook holds it, an idle one needs nothing,
 *  one with sub agents is asked to pause them (stopping would lose their work),
 *  and any other running one is stopped through its terminal. */
export const PauseMethod = {
  HOLD: "hold",
  NONE: "none",
  ASK: "ask",
  STOP: "stop"
} as const;

export function pauseMethod({
  isHeld,
  isIdle,
  hasSubagents
}: {
  isHeld: boolean;
  isIdle: boolean;
  hasSubagents: boolean;
}) {
  if (isHeld) {
    return PauseMethod.HOLD;
  }

  if (isIdle) {
    return PauseMethod.NONE;
  }

  return hasSubagents ? PauseMethod.ASK : PauseMethod.STOP;
}
