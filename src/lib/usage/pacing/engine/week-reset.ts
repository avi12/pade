// A usage window around its reset - pure. No fixed number of minutes decides it:
// everything follows the pace PADE measures off the usage readings.
//
//   * the weekly target's headroom is released once the reset is nearer than
//     the pace would take to spend that headroom - the window is then paced to
//     land on its limit at the reset; further out it is paced to the target;
//   * work done matters more than going without a break: a window whose pace
//     would spend it only a short break before its reset (the weekly one: its
//     target) paces no one;
//   * a weekly window whose headroom is released paces no one either when its
//     pace, held to the reset, fits in what is left;
//   * "what is left" allows for readings being whole percents;
//   * once a week has reset, nothing measured in the old one speaks for the new.

import { PacedWindowKind } from "@/lib/types/pacing";
import type { UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import type { UsageSample } from "@/lib/usage/pacing/engine/usage-pace";
import { DEFAULT_WEEKLY_TARGET_PERCENTAGE } from "@/lib/usage/pacing/target/weekly-target";

const FULL_PERCENTAGE = 100;
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** A window's usage is read in whole percents. */
export const UTILIZATION_STEP = 1;
/** How far the true use may run ahead of a reading: half its step, the most a
 *  rounded reading hides. */
const READING_MARGIN = UTILIZATION_STEP / 2;
/** The longest wait for a reset pacing accepts rather than slow anyone down. */
const SHORT_BREAK_MS: Record<PacedWindowKind, number> = {
  [PacedWindowKind.enum.session]: 30 * 60_000,
  [PacedWindowKind.enum.weekly]: 8 * 60 * 60_000
};

/** A vendor re-stamps a window's reset a little differently on each read
 *  (sub-second jitter in the same window); a new window moves it by hours. */
const RESET_JITTER_MS = 60_000;

/** What is safely left of a window to spend, in percent. */
export function leftToSpend(window: Pick<UsageWindow, "utilization">) {
  return Math.max(0, FULL_PERCENTAGE - window.utilization - READING_MARGIN);
}

/** Whether two readings are of the same window - by its reset, within the
 *  jitter, never by the strings, which differ read to read. */
export function isSameReset({
  previous,
  current
}: {
  previous: Pick<UsageSample, "resetsAt">;
  current: Pick<UsageSample, "resetsAt">;
}) {
  const difference = Math.abs(usageResetTime(current.resetsAt) - usageResetTime(previous.resetsAt));
  if (Number.isNaN(difference)) {
    return current.resetsAt === previous.resetsAt;
  }

  return difference < RESET_JITTER_MS;
}

/** Whether a window asks nothing of its account at `rate` (percent per
 *  millisecond): what is left lasts until a short break before the reset - for a
 *  weekly window, what is left of its target, or of the whole window once the
 *  target's headroom is released. Never while the rate is unmeasured. */
export function fitsToReset({ window, rate, now }: { window: UsageWindow; rate: number | null; now: number }) {
  const remaining = leftToSpend(window);
  const left = usageResetTime(window.resetsAt) - now;
  const isJudgeable = left > 0 && remaining > 0;
  if (rate === null || !isJudgeable) {
    return false;
  }

  if (window.kind !== PacedWindowKind.enum.weekly) {
    return rate * (left - SHORT_BREAK_MS.session) <= remaining;
  }

  const budget = window.budget ?? DEFAULT_WEEKLY_TARGET_PERCENTAGE;
  const unspent = Math.min(remaining, budget - window.utilization);
  const isTargetLasting = unspent > 0 && rate * (left - SHORT_BREAK_MS.weekly) <= unspent;
  const isReleased = isHeadroomReleased({
    budget,
    rate,
    left
  });
  return isTargetLasting || (isReleased && rate * left <= remaining);
}

/** Whether the headroom a `budget` keeps is released: the reset, `left` away, is
 *  nearer than the time the pace takes to spend that headroom. */
export function isHeadroomReleased({ budget, rate, left }: { budget: number; rate: number; left: number }) {
  const headroom = FULL_PERCENTAGE - budget;
  return headroom > 0 && rate * left <= headroom;
}

/** Whether something noted at `at` is from `window`'s current run - always for a
 *  window other than the weekly one. */
export function isSinceWeekStarted({ at, window }: { at: number; window: UsageWindow }) {
  return window.kind !== PacedWindowKind.enum.weekly || !(at < usageResetTime(window.resetsAt) - WEEK_MS);
}

/** The readings that speak for `window` now: a weekly one's own week only. */
export function samplesOfWeek({ samples, window }: { samples: readonly UsageSample[]; window: UsageWindow }) {
  if (window.kind !== PacedWindowKind.enum.weekly) {
    return samples;
  }

  return samples.filter(sample =>
    isSameReset({
      previous: sample,
      current: window
    })
  );
}
