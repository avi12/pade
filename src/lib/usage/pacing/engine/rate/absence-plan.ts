// The planner over what is foretold of the time ahead - pure, without state,
// and blind to where a forecast came from. An empty forecast leaves every
// weight at 1, which is plain even pacing through the same arithmetic.
//
// One rule for every kind of absence - a meeting, a habit, or the user simply
// away now: work is done while they are here, and spaced out while they are not.
// Time ahead is weighed instead of counted: an hour the user is expected at the
// computer weighs 1, an hour foretold away with full confidence weighs
// ABSENT_RATE_SHARE, and less confidence moves it back towards 1. A weekly
// window spreads what is left over the weighed time:
//
//     may spend = left to spend * weight now / weighed time left
//
// so work goes on through an absence at a steady lighter pace, and the time
// before it runs faster by what that frees - never more than 1 / weight times
// its share, and the week's total stays where it was. `usage-pace` applies it.

import type { AbsencePlan } from "@/lib/types/absence";

/** The floor, and the only number here: an absence keeps at least half the pace
 *  of the time around it. Half is where what it lends forward equals what it
 *  keeps, so the time before an absence runs at most twice as fast as it would
 *  have, and the absence never falls under half. */
export const ABSENT_RATE_SHARE = 0.5;

/** How much the user is believed away at `at`: 0 with nothing foretold. */
export function confidenceAt({ plan, at }: { plan: AbsencePlan | undefined; at: number }) {
  return plan?.find(absence => absence.start <= at && at < absence.end)?.confidence ?? 0;
}

/** What a moment weighs against one the user is expected here. */
export function weightOf(confidence: number) {
  return 1 - confidence * (1 - ABSENT_RATE_SHARE);
}

/** The time from `from` to `until` foretold away, each part counted by how
 *  much it is believed. */
export function absentTime({ plan, from, until }: { plan: AbsencePlan | undefined; from: number; until: number }) {
  let total = 0;
  for (const absence of plan ?? []) {
    total += Math.max(0, Math.min(absence.end, until) - Math.max(absence.start, from)) * absence.confidence;
  }

  return total;
}

/** The weight the time from `from` to `until` falls short of its length by. */
export function lentTime(span: { plan: AbsencePlan | undefined; from: number; until: number }) {
  return absentTime(span) * (1 - ABSENT_RATE_SHARE);
}

/** How the pace at `at` compares with an even spread to `until`: above 1 it
 *  runs on time lent by what is ahead, under 1 it is going easy. */
export function paceShare({ plan, at, until }: { plan: AbsencePlan | undefined; at: number; until: number }) {
  const left = until - at;
  const weighed =
    left -
    lentTime({
      plan,
      from: at,
      until
    });
  return weighed > 0
    ? (weightOf(
        confidenceAt({
          plan,
          at
        })
      ) *
        left) /
        weighed
    : 1;
}

/** When a user away at `now` is expected back: the end of the absences that
 *  carry on from now without a gap, or `now` when none is foretold. */
export function expectedReturn({ plan, now }: { plan: AbsencePlan; now: number }) {
  let end = now;
  for (const absence of plan) {
    const isCarryingOn = absence.start <= end && absence.end > end;
    if (isCarryingOn) {
      end = absence.end;
    }
  }

  return end;
}
