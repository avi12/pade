// A usage window around its reset - pure. No fixed number of minutes decides it:
// everything follows the pace PADE measures off the usage readings.
//
//   * a window whose pace, held to the reset, fits in what is left paces no
//     one: nothing is slowed, held or stopped;
//   * the weekly target's headroom is released once the reset is nearer than
//     the pace would take to spend that headroom - the window is then paced to
//     land on its limit at the reset;
//   * "what is left" allows for readings being whole percents;
//   * once a week has reset, nothing measured in the old one speaks for the new.

import { PacedWindowKind } from "@/lib/types/pacing";
import type { UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import type { UsageSample } from "@/lib/usage/pacing/engine/usage-pace";

const FULL_PERCENTAGE = 100;
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** A window's usage is read in whole percents. */
export const UTILIZATION_STEP = 1;
/** How far the true use may run ahead of a reading: half its step, the most a
 *  rounded reading hides. */
const READING_MARGIN = UTILIZATION_STEP / 2;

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

/** Whether what is left of a window holds all its account would spend until it
 *  resets at `rate` (percent per millisecond). Never while the rate is
 *  unmeasured. */
export function fitsToReset({ window, rate, now }: { window: UsageWindow; rate: number | null; now: number }) {
  const remaining = leftToSpend(window);
  const left = usageResetTime(window.resetsAt) - now;
  return rate !== null && left > 0 && remaining > 0 && rate * left <= remaining;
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
