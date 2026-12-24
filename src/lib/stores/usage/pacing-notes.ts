// Pure reads of a paced session's state: whether its stop holds mid-turn, where
// a held session moves next, when it continues, and its status line. Used by
// the pacing loop (usagePacing) and the status selectors (pacingStatus).

import { windowName } from "@/lib/usage/pacing/engine/rate/paced-windows";
import { MILLISECONDS_PER_MINUTE, spokenTime } from "@/lib/usage/pacing/engine/steps/pacing-policy";
import type { PaceState } from "@/lib/usage/pacing/session-control/pause/pace-state";
import { PacePhase } from "@/lib/usage/pacing/shadow-report/pacing-report";
import { formatPercent } from "@/lib/util/format";

const MINUTES = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "minute",
  unitDisplay: "long"
});

/** Asked to rest but still finishing its step - its rest hasn't begun, so it
 *  has no end yet. */
/** Whether pacing's stop must hold mid-turn: the session was asked to stop or
 *  rest and is still finishing - every tool call of it and its subagents is
 *  refused until it has. Stopped, it is idle, and a turn it starts after is the
 *  user's own; one the user took over is theirs. */
export function isStoppingMidTurn(state: Pick<PaceState, "phase"> | undefined) {
  return state?.phase === PacePhase.enum.pausing;
}

export function isRestPending(state: Pick<PaceState, "phase" | "restMs">) {
  return state.phase === PacePhase.enum.pausing && state.restMs !== null;
}

/** Where a held session moves: one that just stopped starts its rest now - not
 *  when PADE asked, since the step it finished may have outlasted the whole
 *  rest - and one the user restarted is taken over. */
export function heldPhase({
  state,
  isWorkingNow
}: {
  state: Pick<PaceState, "phase" | "restUntil" | "restMs">;
  isWorkingNow: boolean;
}) {
  const unchanged = {
    phase: state.phase,
    restUntil: state.restUntil
  };
  const isPausing = state.phase === PacePhase.enum.pausing;
  if (isPausing && isWorkingNow) {
    return unchanged;
  }

  if (isPausing) {
    return {
      phase: PacePhase.enum.paused,
      restUntil: state.restMs === null ? state.restUntil : Date.now() + state.restMs
    };
  }

  if (isWorkingNow) {
    return {
      ...unchanged,
      phase: PacePhase.enum.overridden
    };
  }

  return unchanged;
}

/** When a paused session continues on its own - its rest's end, or the moment
 *  it has room - or null while it is still finishing its step and its rest
 *  hasn't begun. */
export function continueTime(state: Pick<PaceState, "phase" | "readyAt" | "restUntil" | "restMs">) {
  if (isRestPending(state)) {
    return null;
  }

  return state.restUntil ?? state.readyAt;
}

/** The status line for a stopped or resting session. */
export function pacingNote({
  agent,
  state,
  now
}: {
  agent: string;
  state: Pick<PaceState, "phase" | "windowKind" | "utilization" | "pausedAt" | "readyAt" | "restUntil" | "restMs"> &
    Partial<Pick<PaceState, "isHeld" | "hasSubagents" | "continueAt">>;
  now: number;
}) {
  const usage = `${windowName(state.windowKind)} usage (${formatPercent(state.utilization)})`;
  if (state.isHeld === true) {
    const until = spokenTime({
      time: state.restUntil ?? state.continueAt ?? state.readyAt,
      now
    });
    const outlook = state.hasSubagents
      ? "Its subagents are held and use nothing; it carries on by itself"
      : "It carries on by itself";
    return `${agent} is paused until ${until} to slow its ${usage}. ${outlook}`;
  }

  if (state.restUntil !== null) {
    return restNote({
      agent,
      state,
      usage,
      now
    });
  }

  return stopNote({
    agent,
    state,
    usage,
    now
  });
}

function restNote({
  agent,
  state,
  usage,
  now
}: {
  agent: string;
  state: Pick<PaceState, "phase" | "restUntil" | "restMs">;
  usage: string;
  now: number;
}) {
  if (isRestPending(state)) {
    const restMs = state.restMs ?? 0;
    const minutes = Math.max(1, Math.round(restMs / MILLISECONDS_PER_MINUTE));
    const earliestEnd = spokenTime({
      time: now + restMs,
      now
    });
    return `${agent} is finishing its step, then rests for ${MINUTES.format(minutes)} (until ${earliestEnd} at the earliest) to slow its ${usage}`;
  }

  return `${agent} is resting until ${spokenTime({
    time: state.restUntil ?? now,
    now
  })} to slow its ${usage}`;
}

function stopNote({
  agent,
  state,
  usage,
  now
}: {
  agent: string;
  state: Pick<PaceState, "pausedAt" | "readyAt">;
  usage: string;
  now: number;
}) {
  const pausedAt = spokenTime({
    time: state.pausedAt,
    now
  });
  const continuesAt = spokenTime({
    time: state.readyAt,
    now
  });
  return `${agent} paused at ${pausedAt} to pace its ${usage} - continues on its own around ${continuesAt}`;
}
