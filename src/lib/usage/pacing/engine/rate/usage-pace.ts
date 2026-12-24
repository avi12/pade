// The usage-pacing formula - pure, DOM-free and rune-free, so every rule is
// tested on its own (lib/stores/usage/usagePacing applies it to live sessions).
//
// Pacing spreads what is left of a window over the time left until it resets,
// and slows an account only as much as that takes, from the first percent on -
// there is no usage level below which it looks away. A pace that would only
// cost a short break before the reset slows no one (`week-reset`). Each paced window answers
// one question: what share of its current spend can the account keep?
//
//     affordable = (budget - used) / time left
//     allowance  = ALLOWANCE - (used - even spend so far), within 0..ALLOWANCE
//     may spend  = affordable + allowance / payout time
//     keep       = may spend / pace
//
// A window carries what is foretold of its time ahead (`absence-plan`), empty
// when nothing is. The weekly one spreads what is left over weighed time, an
// absent hour weighing less than 1, so the time before an absence runs faster
// and the absence goes on steadily; its even spend follows the same weights. As
// far as an absence is believed, a moment in it pays out no burst allowance, and
// the weekly window never spends into what the absences ahead keep.
//
// The budget is the whole of a session window, but the weekly one keeps a
// headroom spare: its even spend climbs to the user's weekly target (90% unless
// chosen, `target/weekly-target`) by the reset, not 100%. A weekly window given
// all of itself is being rationed to the last percent, with no allowance.
//
// The allowance is the room for bursts. An even spend climbs through nights and
// breaks while nothing is spent, so idle hours refill it (up to ALLOWANCE), and
// every rise in usage - from any session on the account - drains it. One
// session's half-day burst fits in it and slows nothing; several sessions
// bursting at once drain it within hours, and the keep share slides down toward
// what lasts to the reset. A window already spent past its allowance just
// spreads what is left over the time left, so an overspend is paid back a
// little at a time across the rest of the window, never by a long stop.
//
// The pace is the account's measured burn while its agents work, its usage
// deltas over its recent working time, raised to what the agents are running
// right now when that is more (both measured in `burn-rate`): a session that
// starts on, or switches to, a dear model such as Fable counts the moment it
// does, not ten minutes of readings later.
//
// Below SLOW_DOWN_KEEP a window is over pace; a paused session is ready once its
// keep share reaches 1; a stepped-down one can afford its dearer choice again
// once the keep share is well above it (STEP_UP_KEEP). Around a reset the pace
// decides (`week-reset`): a window it lasts out paces no one (the weekly one
// only once its headroom is released), and one released that it doesn't is
// paced to land on its limit. Usage credits that would carry
// an agent past a spent window don't change any of this: going over costs real
// money, which is exactly what pacing is there to save.

import { PACED_WINDOW_MS, PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import {
  ABSENT_RATE_SHARE,
  absentTime,
  confidenceAt,
  lentTime,
  weightOf
} from "@/lib/usage/pacing/engine/rate/absence-plan";
import { MINIMUM_RATE_SPAN_MS } from "@/lib/usage/pacing/engine/rate/burn-rate";
import type { RateOf } from "@/lib/usage/pacing/engine/rate/burn-rate";
import { pacedKind } from "@/lib/usage/pacing/engine/rate/paced-windows";
import { fitsToReset, isHeadroomReleased, leftToSpend } from "@/lib/usage/pacing/engine/rate/week-reset";
import { DEFAULT_WEEKLY_TARGET_PERCENTAGE, RATIONED_BUDGET_PERCENTAGE } from "@/lib/usage/pacing/target/weekly-target";

const FULL_PERCENTAGE = 100;
const WEEKLY_WINDOW_MS = PACED_WINDOW_MS[PacedWindowKind.enum.weekly];
/** How much of each window pacing spreads to its reset when a window states no
 *  budget of its own: the weekly one keeps the default headroom spare. */
const PACED_BUDGET_PERCENTAGE: Record<PacedWindowKind, number> = {
  [PacedWindowKind.enum.session]: FULL_PERCENTAGE,
  [PacedWindowKind.enum.weekly]: DEFAULT_WEEKLY_TARGET_PERCENTAGE
};
/** The burst allowance: how far ahead of an even spend a window may run, in
 *  percent of the window, before the overspend has to be paid back. */
const ALLOWANCE_PERCENTAGE = 10;
/** The allowance is paid out over this share of the window - eight hours of a
 *  week, a quarter of an hour of a session window. */
const PAYOUT_SHARE = 8 / (7 * 24);
/** Under this keep share a window is over pace - a little slack, so the jitter
 *  of whole-percent readings doesn't slow anything. */
const SLOW_DOWN_KEEP = 0.95;
/** A stepped-down session steps back up only once its account could keep this
 *  much more than it spends - clear of what one step saves, so it doesn't
 *  see-saw. */
const STEP_UP_KEEP = 1.3;
/** Halvings that find when a paused session is back on pace - a week down to
 *  well under a second. */
const READY_SEARCH_STEPS = 40;

/** A paced window while it still paces: its kind, reset and budget. Null for an
 *  unpaced kind or a reset unknown or past. */
function pacedWindow({ window, now }: { window: UsageWindow; now: number }) {
  const kind = pacedKind(window.kind);
  const resetAt = usageResetTime(window.resetsAt);
  const isPacedNow = kind !== null && Number.isFinite(resetAt) && resetAt > now;
  return isPacedNow
    ? {
        kind,
        resetAt,
        budget: window.budget ?? PACED_BUDGET_PERCENTAGE[kind],
        absences: window.absences
      }
    : null;
}

type PacedWindow = NonNullable<ReturnType<typeof pacedWindow>>;

/** While the user is away the rate of work doesn't matter, only that it gets
 *  done: a window is left unslowed until it reaches what an even spend allows by
 *  the time they're expected back - all of it, when it resets before then. Past
 *  that it paces as usual, so they return to their burst allowance and to what
 *  is left of the window for work they didn't foresee. */
function isWithinAwayShare({ paced, window }: { paced: PacedWindow; window: UsageWindow }) {
  if (window.awayUntil === undefined) {
    return false;
  }

  const length = PACED_WINDOW_MS[paced.kind];
  const elapsed = Math.min(window.awayUntil, paced.resetAt) - (paced.resetAt - length);
  return window.utilization < (elapsed / length) * paced.budget;
}

/** Whether the window is in its last run: its headroom released, or its reset
 *  too near for a burst allowance to be paid back. */
function isFinalStretch({ paced, rate, now }: { paced: PacedWindow; rate: number; now: number }) {
  const left = paced.resetAt - now;
  return (
    left <= PAYOUT_SHARE * PACED_WINDOW_MS[paced.kind] ||
    isHeadroomReleased({
      budget: paced.budget,
      rate,
      left
    })
  );
}

/** Whether a weekly window is being rationed to its last percent. */
function isRationedBudget({ kind, budget }: Pick<PacedWindow, "kind" | "budget">) {
  return kind === PacedWindowKind.enum.weekly && budget >= RATIONED_BUDGET_PERCENTAGE;
}

/** What a window lets its account spend at `at`, in percent per millisecond,
 *  with `used` spent by then at a pace of `rate` (see the top of this file). */
function maySpendAt({ paced, used, rate, at }: { paced: PacedWindow; used: number; rate: number; at: number }) {
  const length = PACED_WINDOW_MS[paced.kind];
  const { budget } = paced;
  const left = paced.resetAt - at;
  const landing = leftToSpend({ utilization: used }) / left;
  const isReleased = isHeadroomReleased({
    budget,
    rate,
    left
  });
  if (isReleased) {
    return landing;
  }

  const { absences } = paced;
  const confidence = confidenceAt({
    plan: absences,
    at
  });
  // Only the weekly window lends time forward; a session window just stops
  // paying out its burst while the user is away.
  const isWeekly = paced.kind === PacedWindowKind.enum.weekly;
  const weekly = isWeekly ? absences : undefined;
  const ahead = {
    plan: weekly,
    from: at,
    until: paced.resetAt
  };
  const lent = lentTime(ahead);
  const weight = isWeekly ? weightOf(confidence) : 1;
  const isLastPercent = isRationedBudget(paced);
  const allowanceCap = isLastPercent ? 0 : ALLOWANCE_PERCENTAGE * (1 - confidence);
  const elapsed = Math.min(length, Math.max(0, at - (paced.resetAt - length)));
  const even = (Math.min(length, elapsed + lent) / length) * budget;
  const allowance = Math.min(allowanceCap, Math.max(0, ALLOWANCE_PERCENTAGE - (used - even)));
  const unspent = Math.max(0, budget - used);
  const affordable = (unspent * weight) / (left - lent);
  const maySpend = Math.max(0, affordable + allowance / (PAYOUT_SHARE * length));
  // With no time left to pay the allowance back, never past what lands on the
  // limit at the reset.
  if (left <= PAYOUT_SHARE * length) {
    return Math.min(maySpend, landing);
  }

  if (isLastPercent) {
    return maySpend;
  }

  // What is foretold after the moment under way keeps the floor's share of an
  // even spread of what is left, and the burst allowance never spends into it:
  // that is what guarantees an absence ahead still has something to work with.
  const kept =
    ABSENT_RATE_SHARE *
    (unspent / left) *
    absentTime({
      ...ahead,
      plan: weekly?.filter(absence => absence.start > at)
    });
  return kept > 0 ? Math.min(maySpend, (unspent - kept) / (PAYOUT_SHARE * length)) : maySpend;
}

/** The share of its spend at `rate` a window lets its account keep now: 1 is
 *  exactly on pace, under it the account must shed the rest, over it there is
 *  room to spare. Infinite while nothing is spent. */
function keepAt({ paced, window, rate, now }: { paced: PacedWindow; window: UsageWindow; rate: number; now: number }) {
  const maySpend = maySpendAt({
    paced,
    used: window.utilization,
    rate,
    at: now
  });
  return rate > 0 ? maySpend / rate : Number.POSITIVE_INFINITY;
}

/** The keep share a person reads: never under 1 for a window whose pace lasts to
 *  its reset, which paces no one. */
function forecastKeep(check: { paced: PacedWindow; window: UsageWindow; rate: number; now: number }) {
  const keep = keepAt(check);
  const isUnslowed = fitsToReset(check) || isWithinAwayShare(check);
  return isUnslowed ? Math.max(1, keep) : keep;
}

/** When a window would let its account spend at `rate` again if its agents
 *  stopped now - its even spend climbing back toward what is used. Its reset
 *  when that never comes first. */
function readyTime({
  paced,
  window,
  rate,
  now
}: {
  paced: PacedWindow;
  window: UsageWindow;
  rate: number;
  now: number;
}) {
  function isReadyAt(time: number) {
    return (
      maySpendAt({
        paced,
        used: window.utilization,
        rate,
        at: time
      }) >= rate
    );
  }

  if (isReadyAt(now)) {
    return now;
  }

  let early = now;
  let late = paced.resetAt;
  for (let i = 0; i < READY_SEARCH_STEPS; i += 1) {
    const middle = (early + late) / 2;
    if (isReadyAt(middle)) {
      late = middle;
    } else {
      early = middle;
    }
  }

  return late;
}

/** Judge an account's pace, each paced window by its keep share at its pace
 *  (`rateOf`). A window is over pace under SLOW_DOWN_KEEP - or, for a paused
 *  session (`isPaused`), until it is back to 1. The window that keeps the
 *  least is the one reported: its keep share, when the session may go on
 *  (`readyAt`) and when the reset is close enough to continue on its own
 *  (`continueAt`). Null when no window holds it - or none is measured yet. */
export function assessPace({
  account,
  now,
  isPaused,
  rateOf
}: {
  account: AccountUsage | null;
  now: number;
  isPaused: boolean;
  rateOf: RateOf;
}) {
  if (!account) {
    return null;
  }

  let binding: {
    kind: PacedWindowKind;
    window: UsageWindow;
    rate: number;
    keep: number;
    readyAt: number;
    continueAt: number;
  } | null = null;
  for (const window of account.windows) {
    const paced = pacedWindow({
      window,
      now
    });
    const rate = rateOf(window);
    const isUnjudged =
      paced === null ||
      rate === null ||
      fitsToReset({
        window,
        rate,
        now
      }) ||
      isWithinAwayShare({
        paced,
        window
      });
    if (isUnjudged) {
      continue;
    }

    const keep = keepAt({
      paced,
      window,
      rate,
      now
    });
    const isHeldToWhole =
      isPaused ||
      isFinalStretch({
        paced,
        rate,
        now
      });
    const threshold = isHeldToWhole ? 1 : SLOW_DOWN_KEEP;
    const isHolding = keep < threshold && (binding === null || keep < binding.keep);
    if (isHolding) {
      binding = {
        kind: paced.kind,
        window,
        rate,
        keep,
        readyAt: readyTime({
          paced,
          window,
          rate,
          now
        }),
        continueAt: paced.resetAt
      };
    }
  }

  return binding;
}

/** Whether an account could afford a dearer effort or model again: every
 *  paced window keeps well above its spend (STEP_UP_KEEP). A window with no
 *  measured pace yet can't vouch for it. */
export function hasRoomToSpare({
  account,
  now,
  rateOf
}: {
  account: AccountUsage | null;
  now: number;
  rateOf: RateOf;
}) {
  if (!account) {
    return false;
  }

  for (const window of account.windows) {
    const paced = pacedWindow({
      window,
      now
    });
    if (paced === null) {
      continue;
    }

    const rate = rateOf(window);
    const isShort =
      rate === null ||
      keepAt({
        paced,
        window,
        rate,
        now
      }) < STEP_UP_KEEP;
    if (isShort) {
      return false;
    }
  }

  return true;
}

/** One paced window's live line for the Config panel (`paceForecasts`). */
export interface PaceForecast {
  window: UsageWindow;
  resetAt: number;
  /** When it runs out at its pace, or null while that isn't measured (or
   *  nothing is being spent). */
  runOutAt: number | null;
  /** Whether enough working time is behind the pace to judge it. */
  isMeasured: boolean;
  /** The share of its spend the account may keep (see the top of this file),
   *  null while its pace isn't measured or the window is about to reset. */
  keep: number | null;
}

/** Whether a forecast is over pace now - what the Config panel's live line
 *  asks, by the same rule the pacing loop acts on. */
export function isForecastOverPace(forecast: PaceForecast) {
  return forecast.keep !== null && forecast.keep < SLOW_DOWN_KEEP;
}

/** Every paced window's forecast, by kind - for the Config panel's live
 *  lines. A session window runs out at its measured burn; a weekly window at
 *  its spend over the last day (`dailyRateOf`), nights and breaks included -
 *  so a burst early in the week, since slowed by pacing, no longer forecasts
 *  a run-out it won't reach - or, with less than a day of readings, its
 *  average spend since it started. */
export function paceForecasts({
  account,
  now,
  rateOf,
  dailyRateOf
}: {
  account: AccountUsage | null;
  now: number;
  rateOf: RateOf;
  dailyRateOf: RateOf;
}) {
  const forecasts: Partial<Record<PacedWindowKind, PaceForecast>> = {};
  for (const window of account?.windows ?? []) {
    const kind = pacedKind(window.kind);
    const resetAt = usageResetTime(window.resetsAt);
    const isForecastable = kind !== null && forecasts[kind] === undefined && Number.isFinite(resetAt) && resetAt > now;
    if (!isForecastable) {
      continue;
    }

    const rate = rateOf(window);
    const elapsed = Math.max(MINIMUM_RATE_SPAN_MS, now - (resetAt - WEEKLY_WINDOW_MS));
    const runOutRate =
      kind === PacedWindowKind.enum.weekly ? (dailyRateOf(window) ?? window.utilization / elapsed) : rate;
    const isNoRunOut = runOutRate === null || runOutRate <= 0;
    const paced = pacedWindow({
      window,
      now
    });
    const isKeepKnown = paced !== null && rate !== null;
    forecasts[kind] = {
      window,
      resetAt,
      runOutAt: isNoRunOut ? null : now + (FULL_PERCENTAGE - window.utilization) / runOutRate,
      isMeasured: rate !== null,
      keep: isKeepKnown
        ? forecastKeep({
            paced,
            window,
            rate,
            now
          })
        : null
    };
  }

  return forecasts;
}
