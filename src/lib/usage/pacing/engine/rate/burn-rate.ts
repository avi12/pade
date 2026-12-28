// Burn-rate sampling for usage pacing: the readings each window keeps while
// its agents work, and the rates read from them - the working burn, the daily
// rate and the load-projected pace (`usage-pace` judges a window by them).

import { PACED_WINDOW_MS, PacedWindowKind } from "@/lib/types/pacing";
import type { UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { isSameReset, UTILIZATION_STEP } from "@/lib/usage/pacing/engine/rate/week-reset";
import { DEFAULT_WEEKLY_TARGET_PERCENTAGE } from "@/lib/usage/pacing/target/weekly-target";

/** Two readings further apart than this span idle time, not burn - skipped. */
const MAXIMUM_SAMPLE_GAP_MS = 5 * 60_000;
/** A burn rate needs at least this much working time behind it… */
export const MINIMUM_RATE_SPAN_MS = 10 * 60_000;
/** …and only this much recent working time counts toward it (breaks between
 *  are skipped, not counted) - long enough to hold two of a window's
 *  whole-percent ticks at a slow, paced burn. */
export const RATE_HISTORY_MS = 3 * 60 * 60_000;
/** This much working time without a single tick says the burn is slower than
 *  the readings can show; less says nothing yet - a whole percent can take
 *  over an hour to cross at a paced burn. */
const ZERO_EVIDENCE_SPAN_MS = 2 * 60 * 60_000;
/** The slowest burn the readings can tell from none: one tick in that span. */
const SLOWEST_MEASURABLE_RATE = UTILIZATION_STEP / ZERO_EVIDENCE_SPAN_MS;
/** A window's daily readings reach back this far… */
const DAILY_SPAN_MS = 24 * 60 * 60_000;
/** …one kept per this much time, the newest always current… */
const DAILY_READING_SPACING_MS = 60 * 60_000;
/** …and a daily rate needs this much time behind it, or it says more about
 *  the last hour than the day. */
const MINIMUM_DAILY_SPAN_MS = 6 * 60 * 60_000;
const WEEKLY_WINDOW_MS = PACED_WINDOW_MS[PacedWindowKind.enum.weekly];

/** One reading of a window's usage, taken while one of its agents was working. */
export interface UsageSample {
  at: number;
  utilization: number;
  resetsAt?: string | null;
}

/** The tail of the readings this much working time long is read on its own
 *  too, so a burn that speeds up counts within the hour, not after the whole
 *  history has caught up (usage that suddenly costs more per task, say). */
const RECENT_BURN_MS = 45 * 60_000;
/** The recent burn wins only once it runs this much faster than the whole
 *  history: below that it is the jitter of whole-percent ticks. */
const SPED_UP_RATIO = 1.25;
/** Its first and last ticks must be this far apart: a tick shows up to a
 *  reading late (a minute), so the timing stays within a tenth, well under
 *  `SPED_UP_RATIO`. */
const MINIMUM_RECENT_TICK_SPAN_MS = 20 * 60_000;

/** What consecutive readings of one window show over their working time: the
 *  rise and the span, and the ticks (whole-percent rises) inside it. */
function tallyTicks(samples: readonly UsageSample[]) {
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

  return {
    spent,
    span,
    firstTickAt,
    tickSpan: firstTickAt === null ? 0 : lastTickAt - firstTickAt,
    spentAfterFirstTick
  };
}

type TickTally = ReturnType<typeof tallyTicks>;

/** Whether a tally holds two ticks at least `minimumSpan` apart to time the
 *  burn by. */
function isTickToTick({ tally, minimumSpan }: { tally: TickTally; minimumSpan: number }) {
  return tally.spentAfterFirstTick > 0 && tally.tickSpan >= minimumSpan;
}

/** The burn a tally shows: tick to tick where it can, never faster than the
 *  flat stretch since the first tick allows. */
function tallyRate(tally: TickTally) {
  const isTimed = isTickToTick({
    tally,
    minimumSpan: MINIMUM_RATE_SPAN_MS
  });
  const estimate = isTimed ? tally.spentAfterFirstTick / tally.tickSpan : tally.spent / tally.span;
  // Since the first tick the window has crossed no more than what it shows,
  // and not yet the next whole percent.
  const sinceFirstTick = tally.span - (tally.firstTickAt ?? 0);
  const ceiling = sinceFirstTick > 0 ? (tally.spentAfterFirstTick + UTILIZATION_STEP) / sinceFirstTick : estimate;
  return Math.min(estimate, ceiling);
}

/** The readings of the last `RECENT_BURN_MS` of working time. */
function recentWork(samples: readonly UsageSample[]) {
  let working = 0;
  let iStart = samples.length - 1;
  while (iStart > 0 && working < RECENT_BURN_MS) {
    const gap = samples[iStart].at - samples[iStart - 1].at;
    const isWorkingStretch = gap > 0 && gap <= MAXIMUM_SAMPLE_GAP_MS;
    working += isWorkingStretch ? gap : 0;
    iStart -= 1;
  }

  return samples.slice(iStart);
}

/** How fast a window is being spent while its agents work, in percent per
 *  millisecond, from consecutive readings of the same window over the working
 *  time between them. The readings move in whole percents, so a short span
 *  mostly reads a flat line however fast the burn: it is measured tick to tick
 *  (the rise after the first tick, over the working time to the last one),
 *  never faster than the flat stretch since allows. A burn that has clearly
 *  sped up over the last `RECENT_BURN_MS`, timed tick to tick there, counts at
 *  once; one that slowed down waits for the history, the safe side. Null until
 *  enough working time is behind it, and while no tick has shown in less than
 *  `ZERO_EVIDENCE_SPAN_MS` - a flat line that short is no evidence of no burn. */
export function burnRate(samples: readonly UsageSample[]) {
  const whole = tallyTicks(samples);
  if (whole.span < MINIMUM_RATE_SPAN_MS) {
    return null;
  }

  if (whole.firstTickAt === null) {
    return whole.span >= ZERO_EVIDENCE_SPAN_MS ? 0 : null;
  }

  const steady = tallyRate(whole);
  const recent = tallyTicks(recentWork(samples));
  const isRecentTimed = isTickToTick({
    tally: recent,
    minimumSpan: MINIMUM_RECENT_TICK_SPAN_MS
  });
  const recentRate = isRecentTimed ? tallyRate(recent) : 0;
  return recentRate > steady * SPED_UP_RATIO ? recentRate : steady;
}

/** A window's burn readings with a new one added, back to `RATE_HISTORY_MS` of
 *  working time and no further than a day. Breaks don't count against the
 *  history, as they don't count toward the rate: a wall-clock cut kept work
 *  broken by breaks from ever adding up to the flat stretch that measures a
 *  slow burn, so a stepped-down session never had the room to step back up. */
export function withBurnReading({ samples, reading }: { samples: readonly UsageSample[]; reading: UsageSample }) {
  const kept = [reading];
  let working = 0;
  let laterAt = reading.at;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const sample = samples[i];
    const isPastHistory = working >= RATE_HISTORY_MS || sample.at < reading.at - DAILY_SPAN_MS;
    if (isPastHistory) {
      break;
    }

    const gap = laterAt - sample.at;
    const isWorkingStretch = gap > 0 && gap <= MAXIMUM_SAMPLE_GAP_MS;
    working += isWorkingStretch ? gap : 0;
    laterAt = sample.at;
    kept.push(sample);
  }

  return kept.toReversed();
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

/** The pace a weekly window is judged by once a day of its readings is
 *  measured (`dailyRate`): its spend over that day, nights and breaks
 *  included. The time ahead of it holds nights and breaks too, so the burn
 *  while agents work, set against it, rationed a quiet week as though the
 *  agents never stopped. Null for any other window, and while the day isn't
 *  measured yet - the working burn judges it then. */
export function dayLongPace({ window, daily }: { window: UsageWindow; daily: number | null }) {
  const isWeekly = window.kind === PacedWindowKind.enum.weekly;
  return isWeekly ? daily : null;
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
  /** The account's working load now (lib/usage/pacing/engine/round/load-shedding). */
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
