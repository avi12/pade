// The usage-pacing formula - pure, DOM-free and rune-free, so every rule is
// tested on its own (lib/stores/usage/usagePacing applies it to live sessions).
//
// Pacing spreads what is left of a window over the time left until it resets,
// and slows an account only as much as that takes, from the first percent on -
// there is no usage level below which it looks away. Each paced window answers
// one question: what share of its current spend can the account keep?
//
//     affordable = (budget - used) / time left
//     allowance  = ALLOWANCE - (used - even spend so far), within 0..ALLOWANCE
//     may spend  = affordable + allowance / payout time
//     keep       = may spend / pace
//
// With "work more while I'm away" on, a weekly window's may spend is multiplied
// by its presence multiplier (`presence/presence-boost`): above 1 while the user
// is away, below it while here - never in the last stretch before the reset or
// once rationed, and never so fast that what is left of the budget would be
// gone within one payout time.
//
// While the user is away in a long enough calendar event, a window carries a
// spacing plan (`event-spacing`): its may spend is then never more than the
// plan's line allows, and no rest runs past the plan's end.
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
// deltas over its recent working time (`burnRate`), raised to what the agents
// are running right now when that is more (`projectedRate`): a session that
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

import { PacedWindowKind } from "@/lib/types/pacing";
import type { SpacingPlan } from "@/lib/types/spacing";
import type { AccountUsage, UsageWindow, UsageWindowKind } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { isAheadOfLine, spacedRate } from "@/lib/usage/pacing/engine/event-spacing";
import {
  fitsToReset,
  isHeadroomReleased,
  isSameReset,
  leftToSpend,
  UTILIZATION_STEP
} from "@/lib/usage/pacing/engine/week-reset";
import { DEFAULT_WEEKLY_TARGET_PERCENTAGE, RATIONED_BUDGET_PERCENTAGE } from "@/lib/usage/pacing/target/weekly-target";

const FULL_PERCENTAGE = 100;
/** Two readings further apart than this span idle time, not burn - skipped. */
const MAXIMUM_SAMPLE_GAP_MS = 5 * 60_000;
/** A burn rate needs at least this much working time behind it… */
export const MINIMUM_RATE_SPAN_MS = 10 * 60_000;
/** …and only this much recent working time counts toward it - long enough to
 *  hold two of a window's whole-percent ticks at a slow, paced burn. */
export const RATE_HISTORY_MS = 3 * 60 * 60_000;
/** This much working time without a single tick says the burn is slower than
 *  the readings can show; less says nothing yet - a whole percent can take
 *  over an hour to cross at a paced burn. */
const ZERO_EVIDENCE_SPAN_MS = 2 * 60 * 60_000;
/** The slowest burn the readings can tell from none: one tick in that span. */
const SLOWEST_MEASURABLE_RATE = UTILIZATION_STEP / ZERO_EVIDENCE_SPAN_MS;
/** The shortest rest a slowed session takes - a rest of seconds is all
 *  interruption and no saving. */
const MINIMUM_REST_MS = 2 * 60_000;
/** The shortest stretch a slowed session works between two rests - long enough
 *  to get something done, so rests come as short, regular breaks. */
const MINIMUM_WORK_STRETCH_MS = 5 * 60_000;
/** A window's daily readings reach back this far… */
const DAILY_SPAN_MS = 24 * 60 * 60_000;
/** …one kept per this much time, the newest always current… */
const DAILY_READING_SPACING_MS = 60 * 60_000;
/** …and a daily rate needs this much time behind it, or it says more about
 *  the last hour than the day. */
const MINIMUM_DAILY_SPAN_MS = 6 * 60 * 60_000;
/** How long a weekly window runs, start to reset. */
const WEEKLY_WINDOW_MS = 7 * DAILY_SPAN_MS;
/** How long a session window runs, start to reset. */
const SESSION_WINDOW_MS = 5 * 60 * 60_000;
const WINDOW_MS: Record<PacedWindowKind, number> = {
  [PacedWindowKind.enum.session]: SESSION_WINDOW_MS,
  [PacedWindowKind.enum.weekly]: WEEKLY_WINDOW_MS
};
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
/** The longest a slowed session rests before it works a stretch again, so the
 *  pace is measured afresh rather than trusted for days - the slower the keep
 *  share, the more of each cycle is rest, up to this. */
const MAXIMUM_REST_MS = 2 * 60 * 60_000;
/** Halvings that find when a paused session is back on pace - a week down to
 *  well under a second. */
const READY_SEARCH_STEPS = 40;

/** What a person calls each paced window. A window of another kind (a
 *  per-model cap, extra usage) is never paced. */
const PACED_WINDOW_NAMES: Record<PacedWindowKind, string> = {
  [PacedWindowKind.enum.session]: "session",
  [PacedWindowKind.enum.weekly]: "weekly"
};

/** The paced kind a window is, or null for a window pacing never watches. */
function pacedKind(kind: UsageWindowKind) {
  const parsed = PacedWindowKind.safeParse(kind);
  return parsed.success ? parsed.data : null;
}

/** The paced windows an account reports, in the enum's order - a plan without
 *  a session limit (Claude Ultra) reports only its weekly one. Every paced
 *  window while there is no reading, since nothing says which the plan has. */
export function reportedPacedKinds(account: AccountUsage | null) {
  if (account === null) {
    return PacedWindowKind.options;
  }

  const reported = new Set(account.windows.map(window => pacedKind(window.kind)));
  return PacedWindowKind.options.filter(kind => reported.has(kind));
}

/** When the last of an account's paced windows resets - how long "Skip this
 *  window" holds when no verdict names the window. Null with none known. */
export function lastPacedReset(account: AccountUsage | null) {
  let last: number | null = null;
  for (const window of account?.windows ?? []) {
    const resetAt = usageResetTime(window.resetsAt);
    const isLaterPacedReset =
      pacedKind(window.kind) !== null && Number.isFinite(resetAt) && (last === null || resetAt > last);
    if (isLaterPacedReset) {
      last = resetAt;
    }
  }

  return last;
}

export function windowName(kind: UsageWindowKind) {
  const paced = pacedKind(kind);
  return paced === null ? kind : PACED_WINDOW_NAMES[paced];
}

/** One reading of a window's usage, taken while one of its agents was working. */
export interface UsageSample {
  at: number;
  utilization: number;
  resetsAt?: string | null;
}

/** How fast a window is being spent while its agents work, in percent per
 *  millisecond, from consecutive readings of the same window over the working
 *  time between them. The readings move in whole percents, so a short span
 *  mostly reads a flat line however fast the burn: it is measured tick to tick
 *  (the rise after the first tick, over the working time to the last one),
 *  never faster than the flat stretch since allows. Null until enough working
 *  time is behind it, and while no tick has shown in less than
 *  `ZERO_EVIDENCE_SPAN_MS` - a flat line that short is no evidence of no burn. */
export function burnRate(samples: readonly UsageSample[]) {
  let spent = 0;
  let span = 0;
  let firstTickAt: number | null = null;
  let lastTickAt = 0;
  let spentAfterFirstTick = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const previous = samples[i - 1];
    const current = samples[i];
    const gap = current.at - previous.at;
    const isSameWindow = isSameReset({
      previous,
      current
    });
    const isWorkingStretch = gap > 0 && gap <= MAXIMUM_SAMPLE_GAP_MS;
    const rise = current.utilization - previous.utilization;
    const isUnusableSample = !isSameWindow || !isWorkingStretch || rise < 0;
    if (isUnusableSample) {
      continue;
    }

    spent += rise;
    span += gap;
    const isTick = rise > 0;
    if (!isTick) {
      continue;
    }

    if (firstTickAt === null) {
      firstTickAt = span;
    } else {
      spentAfterFirstTick += rise;
      lastTickAt = span;
    }
  }

  if (span < MINIMUM_RATE_SPAN_MS) {
    return null;
  }

  if (firstTickAt === null) {
    return span >= ZERO_EVIDENCE_SPAN_MS ? 0 : null;
  }

  const tickSpan = lastTickAt - firstTickAt;
  const isTickToTick = spentAfterFirstTick > 0 && tickSpan >= MINIMUM_RATE_SPAN_MS;
  const estimate = isTickToTick ? spentAfterFirstTick / tickSpan : spent / span;
  // Since the first tick the window has crossed no more than what it shows,
  // and not yet the next whole percent.
  const sinceFirstTick = span - firstTickAt;
  const ceiling = sinceFirstTick > 0 ? (spentAfterFirstTick + UTILIZATION_STEP) / sinceFirstTick : estimate;
  return Math.min(estimate, ceiling);
}

/** A window's daily readings with a new one added: one an hour over the last
 *  day of the same window, the newest replaced by the latest. Unlike the burn
 *  readings, these are never restarted by a pacing step. */
export function withDailyReading({ readings, reading }: { readings: readonly UsageSample[]; reading: UsageSample }) {
  const kept = readings.filter(
    each =>
      each.at > reading.at - DAILY_SPAN_MS &&
      isSameReset({
        previous: each,
        current: reading
      })
  );
  const lastKept = kept.at(-2);
  const isNewestReplaced = lastKept !== undefined && reading.at - lastKept.at < DAILY_READING_SPACING_MS;
  return [...(isNewestReplaced ? kept.slice(0, -1) : kept), reading];
}

/** How fast a window was spent over about the last day, nights and breaks
 *  included, in percent per millisecond: the rise from its oldest daily
 *  reading to its newest, over the time between. Null with less than
 *  `MINIMUM_DAILY_SPAN_MS` behind it. */
export function dailyRate(readings: readonly UsageSample[]) {
  const oldest = readings.at(0);
  const newest = readings.at(-1);
  if (oldest === undefined || newest === undefined) {
    return null;
  }

  const span = newest.at - oldest.at;
  return span >= MINIMUM_DAILY_SPAN_MS ? Math.max(0, newest.utilization - oldest.utilization) / span : null;
}

/** How far the load forecast may lift a measured burn. Load and burn are only
 *  loosely tied - a scan can catch the load near zero, or count a burst the
 *  readings never show - and an unbounded forecast once read 1,363% an hour,
 *  which stopped sessions until the weekly reset. A dear model joining still
 *  counts at once, up to this many times what the account measures. */
const MAXIMUM_PROJECTED_RISE = 3;

/** The pace to judge a week already past its target by while none is measured -
 *  its last day's, else its average so far. Whole-percent readings can sit still
 *  for hours near the end of a week, and holding no one until one ticks lets
 *  every session run on past the target. Null for any other window. */
export function pastTargetRate({ window, daily, now }: { window: UsageWindow; daily: number | null; now: number }) {
  const resetAt = usageResetTime(window.resetsAt);
  const target = window.budget ?? DEFAULT_WEEKLY_TARGET_PERCENTAGE;
  const isPastTarget = window.kind === "weekly" && window.utilization >= target && Number.isFinite(resetAt);
  if (!isPastTarget) {
    return null;
  }

  const elapsed = Math.max(MINIMUM_RATE_SPAN_MS, now - (resetAt - WEEKLY_WINDOW_MS));
  return daily ?? window.utilization / elapsed;
}

/** An account's pace as its agents run now: the measured burn, raised to what
 *  the sessions working now would spend at the burn per unit of load measured
 *  last (`ratePerLoad`), at most `MAXIMUM_PROJECTED_RISE` times the measured
 *  burn - so a session starting on, or switching to, a dear model counts at
 *  once. A measured zero only says the burn is below what whole-percent
 *  readings show, so the cap counts it as that slowest measurable burn rather
 *  than silencing the forecast. Either alone when the other is unknown; null
 *  when both are. */
export function projectedRate({
  measured,
  ratePerLoad,
  load
}: {
  measured: number | null;
  ratePerLoad: number | null;
  /** The account's working load now (lib/usage/pacing/engine/load-shedding). */
  load: number;
}) {
  const forecast = ratePerLoad === null ? null : ratePerLoad * load;
  if (measured === null) {
    return forecast;
  }

  if (forecast === null) {
    return measured;
  }

  const ceiling = Math.max(measured, SLOWEST_MEASURABLE_RATE) * MAXIMUM_PROJECTED_RISE;
  return Math.min(Math.max(measured, forecast), ceiling);
}

/** The pace each window's account is measured at, in percent per millisecond -
 *  null while it isn't measured yet. */
export type RateOf = (window: UsageWindow) => number | null;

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
        // Presence only ever moves a weekly window (`presence/presence-boost`).
        multiplier: kind === PacedWindowKind.enum.weekly ? (window.presenceMultiplier ?? 1) : 1,
        spacing: window.spacing
      }
    : null;
}

type PacedWindow = NonNullable<ReturnType<typeof pacedWindow>>;

/** Whether the window is in its last run: its headroom released, or its reset
 *  too near for a burst allowance to be paid back. */
function isFinalStretch({ paced, rate, now }: { paced: PacedWindow; rate: number; now: number }) {
  const left = paced.resetAt - now;
  return (
    left <= PAYOUT_SHARE * WINDOW_MS[paced.kind] ||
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
function unspacedMaySpendAt({ paced, used, rate, at }: { paced: PacedWindow; used: number; rate: number; at: number }) {
  const length = WINDOW_MS[paced.kind];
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

  const isLastPercent = isRationedBudget(paced);
  const allowanceCap = isLastPercent ? 0 : ALLOWANCE_PERCENTAGE;
  const elapsed = Math.min(length, Math.max(0, at - (paced.resetAt - length)));
  const even = (elapsed / length) * budget;
  const allowance = Math.min(allowanceCap, Math.max(0, ALLOWANCE_PERCENTAGE - (used - even)));
  const affordable = Math.max(0, budget - used) / left;
  const maySpend = Math.max(0, affordable + allowance / (PAYOUT_SHARE * length));
  // With no time left to pay the allowance back, never past what lands on the
  // limit at the reset.
  if (left <= PAYOUT_SHARE * length) {
    return Math.min(maySpend, landing);
  }

  if (isLastPercent) {
    return maySpend;
  }

  // The presence boost never goes so fast that what is left of the budget
  // would be gone within one payout time, and adds nothing inside the headroom,
  // where only a pace that fits goes unslowed. The landing rate is no ceiling
  // for it: a fresh burst allowance is already above that.
  const multiplier = used < budget ? paced.multiplier : Math.min(1, paced.multiplier);
  const ceiling = Math.max(0, budget - used) / (PAYOUT_SHARE * length);
  return Math.min(maySpend * multiplier, Math.max(maySpend, ceiling));
}

/** The same, held under the line of a spacing plan while the spend is ahead of
 *  it: no burst allowance front-loads an event. */
function maySpendAt(check: { paced: PacedWindow; used: number; rate: number; at: number }) {
  const maySpend = unspacedMaySpendAt(check);
  const { spacing } = check.paced;
  const isHeldToLine =
    spacing !== undefined &&
    check.at < spacing.endsAt &&
    isAheadOfLine({
      plan: spacing,
      used: check.used,
      at: check.at
    });
  return isHeldToLine
    ? Math.min(
        maySpend,
        spacedRate({
          plan: spacing,
          used: check.used,
          at: check.at
        })
      )
    : maySpend;
}

/** The line to spend a window along from `now` over the event ending at
 *  `eventEnd`: what it may spend now, kept up over the event and bounded by
 *  its budget; a session window's share of what it has left, spread evenly to
 *  its reset, since its allowance is all burst. Null when the window isn't
 *  paced or is in its last stretch, where it lands on its limit as ever. */
export function spacingPlanOf({
  window,
  rate,
  eventEnd,
  now
}: {
  window: UsageWindow;
  rate: number;
  eventEnd: number;
  now: number;
}) {
  const paced = pacedWindow({
    window: {
      ...window,
      spacing: undefined
    },
    now
  });
  const isUnspaced =
    paced === null ||
    eventEnd <= now ||
    isFinalStretch({
      paced,
      rate,
      now
    });
  if (isUnspaced) {
    return null;
  }

  const endsAt = Math.min(eventEnd, paced.resetAt);
  const span = endsAt - now;
  const unspent = Math.max(0, paced.budget - window.utilization);
  const atTodaysPace =
    unspacedMaySpendAt({
      paced,
      used: window.utilization,
      rate,
      at: now
    }) * span;
  const evenShare = (unspent * span) / (paced.resetAt - now);
  const isSessionWindow = paced.kind === PacedWindowKind.enum.session;
  const amount = Math.min(unspent, isSessionWindow ? evenShare : atTodaysPace);
  return {
    eventEnd,
    plannedAt: now,
    endsAt,
    usedAtPlan: window.utilization,
    amount,
    evenRate: amount / span,
    resetsAt: window.resetsAt
  } satisfies SpacingPlan;
}

/** What a window lets its account spend now, presence aside, in percent per
 *  millisecond - null once it paces no one. */
export function maySpendOf({ window, rate, now }: { window: UsageWindow; rate: number; now: number }) {
  const paced = pacedWindow({
    window: {
      ...window,
      presenceMultiplier: undefined,
      spacing: undefined
    },
    now
  });
  return paced === null
    ? null
    : maySpendAt({
        paced,
        used: window.utilization,
        rate,
        at: now
      });
}

/** Why a window takes no presence multiplier. */
export const BoostBar = {
  LAST_STRETCH: "lastStretch",
  RATIONED: "rationed",
  HEADROOM: "headroom"
} as const;

export type BoostBar = (typeof BoostBar)[keyof typeof BoostBar];

function barred(bar: BoostBar) {
  return {
    bar,
    multiplier: 1
  };
}

/** What a window's presence multiplier really does to what it may spend now:
 *  the factor, or why none applies. With no measured `rate`, only the last
 *  stretch by time is known. */
export function presenceEffect({ window, rate, now }: { window: UsageWindow; rate: number | null; now: number }) {
  const paced = pacedWindow({
    window: {
      ...window,
      spacing: undefined
    },
    now
  });
  const isLastStretch =
    paced === null ||
    (rate === null
      ? paced.resetAt - now <= PAYOUT_SHARE * WINDOW_MS[paced.kind]
      : isFinalStretch({
          paced,
          rate,
          now
        }));
  if (paced === null || isLastStretch) {
    return barred(BoostBar.LAST_STRETCH);
  }

  if (isRationedBudget(paced)) {
    return barred(BoostBar.RATIONED);
  }

  const isFasterInHeadroom = window.utilization >= paced.budget && paced.multiplier > 1;
  if (isFasterInHeadroom) {
    return barred(BoostBar.HEADROOM);
  }

  if (rate === null) {
    return {
      bar: null,
      multiplier: paced.multiplier
    };
  }

  const check = {
    used: window.utilization,
    rate,
    at: now
  };
  const plain = maySpendAt({
    ...check,
    paced: {
      ...paced,
      multiplier: 1
    }
  });
  const applied = maySpendAt({
    ...check,
    paced
  });
  return {
    bar: null,
    multiplier: plain > 0 ? applied / plain : 1
  };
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
  return fitsToReset(check) ? Math.max(1, keep) : keep;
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
        // Nothing rests past the end of an event it is spread over.
        readyAt: Math.min(
          readyTime({
            paced,
            window,
            rate,
            now
          }),
          paced.spacing?.endsAt ?? paced.resetAt
        ),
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

/** When a slowed session's rest ends: its rhythm's rest from now, never past the
 *  moment it would be back on pace anyway. */
export function slowRestUntil({ keep, readyAt, now }: { keep: number; readyAt: number; now: number }) {
  return Math.min(readyAt, now + workRhythm(keep).rest);
}
