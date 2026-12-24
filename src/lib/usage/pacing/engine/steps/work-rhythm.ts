// How an over-pace session is slowed by rests - pure: the work-and-rest rhythm
// that keeps it to its account's keep share, and when one rest ends.

import { PacingStep } from "@/lib/types/pacing";
import type { UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { leftToSpend, LONGEST_BREAK_MS } from "@/lib/usage/pacing/engine/rate/week-reset";

/** The shortest rest a slowed session takes - a rest of seconds is all
 *  interruption and no saving. */
const MINIMUM_REST_MS = 2 * 60_000;
/** The shortest stretch a slowed session works between two rests - long enough
 *  to get something done, so rests come as short, regular breaks. */
const MINIMUM_WORK_STRETCH_MS = 5 * 60_000;
/** The longest a slowed session rests before it works a stretch again, so the
 *  pace is measured afresh rather than trusted for days - the slower the keep
 *  share, the more of each cycle is rest, up to this. */
const MAXIMUM_REST_MS = 2 * 60 * 60_000;

/** The shortest waits that still keep an over-pace account to its keep share:
 *  how long to work, then how long to rest, in a cycle that repeats. A cycle of
 *  work `stretch` then rest averages out to the keep share (the duty) when
 *
 *     rest = stretch × (1 / duty - 1)
 *
 *  for any stretch - so the waits are shortest with the shortest stretch worth
 *  working (MINIMUM_WORK_STRETCH_MS). A rest under MINIMUM_REST_MS is all
 *  interruption and no saving, so with a high duty the stretch grows instead,
 *  keeping the rest at its minimum and the duty intact. No rest runs past
 *  MAXIMUM_REST_MS: under the duty that takes, the next stretch measures the
 *  pace again. */
export function workRhythm(duty: number) {
  const boundedDuty = Math.min(1, Math.max(0, duty));
  const isLongestRest = boundedDuty <= MINIMUM_WORK_STRETCH_MS / (MINIMUM_WORK_STRETCH_MS + MAXIMUM_REST_MS);
  if (isLongestRest) {
    return {
      stretch: MINIMUM_WORK_STRETCH_MS,
      rest: MAXIMUM_REST_MS
    };
  }

  if (boundedDuty === 1) {
    return {
      stretch: MINIMUM_WORK_STRETCH_MS,
      rest: MINIMUM_REST_MS
    };
  }

  const restPerWork = 1 / boundedDuty - 1;
  const stretch = Math.max(MINIMUM_WORK_STRETCH_MS, MINIMUM_REST_MS / restPerWork);
  return {
    stretch,
    rest: stretch * restPerWork
  };
}

/** Whether one shortest stretch of work at `rate` would spend more than is left
 *  of a window - a session can't afford one, rest or no rest since the last. */
export function isShortOfStretch({ window, rate }: { window: UsageWindow; rate: number }) {
  return leftToSpend(window) < rate * MINIMUM_WORK_STRETCH_MS;
}

/** Whether not even the slowest rhythm fits what is left of a window - the one
 *  case a session stops until there is room rather than resting: nothing is
 *  left, or not one stretch of work and the reset is further off than the
 *  longest rest. Nearer than that, a rest to the moment the rest of the window
 *  lasts at full pace lands on the limit instead. */
export function isOutOfRoom({ window, rate, now }: { window: UsageWindow; rate: number; now: number }) {
  if (leftToSpend(window) <= 0) {
    return true;
  }

  const isResetFar = usageResetTime(window.resetsAt) - now > MAXIMUM_REST_MS;
  return (
    isResetFar &&
    isShortOfStretch({
      window,
      rate
    })
  );
}

/** Whether a rest is the step to take: the rest step, while some rhythm still
 *  fits what is left - short rests between stretches of work (`workRhythm`).
 *  When none does (`isOutOfRoom`), a stop takes over. */
export function shouldRest({
  step,
  binding
}: {
  step: PacingStep;
  binding: {
    window: UsageWindow;
    rate: number;
  };
}) {
  return (
    step === PacingStep.enum.rest &&
    !isOutOfRoom({
      ...binding,
      now: Date.now()
    })
  );
}

/** A rest's end as the user's presence allows it: a user who isn't idle waits
 *  `LONGEST_BREAK_MS` at most. */
function breakCappedUntil({ until, now, isUserAway }: { until: number; now: number; isUserAway: boolean }) {
  return isUserAway ? until : Math.min(until, now + LONGEST_BREAK_MS);
}

/** When a slowed session's rest ends: its rhythm's rest from now, never past the
 *  moment it would be back on pace anyway, nor past the longest break while the
 *  user is here. */
export function slowRestUntil({
  keep,
  readyAt,
  now,
  isUserAway = false
}: {
  keep: number;
  readyAt: number;
  now: number;
  isUserAway?: boolean;
}) {
  return breakCappedUntil({
    until: Math.min(readyAt, now + workRhythm(keep).rest),
    now,
    isUserAway
  });
}

/** A paced session's state with its running rest cut to what the user's
 *  presence allows - the same object when it already fits. */
export function withBreakCapped<State extends { restUntil: number | null }>({
  state,
  now,
  isUserAway
}: {
  state: State;
  now: number;
  isUserAway: boolean;
}) {
  if (state.restUntil === null) {
    return state;
  }

  const restUntil = breakCappedUntil({
    until: state.restUntil,
    now,
    isUserAway
  });
  return restUntil < state.restUntil
    ? {
        ...state,
        restUntil
      }
    : state;
}
