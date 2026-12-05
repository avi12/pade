// How long the user usually takes to come back to a session - perceived from
// their own gaps, never a setting or a fixed number of minutes. A gap runs from
// a prompt (or Continue anyway) to the next time they touch that session; one
// that spans sleep, PADE being closed or the user being away is not recorded
// (lib/stores/usage/continuedRuns). Pure.

import { z } from "@/lib/zod";

/** Nine gaps in ten are shorter: an ordinary pause doesn't read as leaving. */
const GAP_QUANTILE = 0.9;
/** Fewer gaps than this say nothing yet about a rhythm. */
export const MINIMUM_GAPS = 10;
/** Only this many of the newest gaps are kept: older habits are history. */
const KEPT_GAPS = 50;
/** Each newer gap leaves the older ones counting this much of what they did. */
const OLDER_GAP_WEIGHT = 0.95;
/** Sessions whose own gaps are remembered, the least recently used dropped. */
const KEPT_SESSIONS = 40;

const Gaps = z.array(z.number().nonnegative());

export const Rhythm = z.object({
  /** Every session's gaps in milliseconds, oldest first. */
  all: Gaps,
  /** Each session's own, the least recently added to first. */
  sessions: z.array(
    z.object({
      key: z.string(),
      gaps: Gaps
    })
  )
});

export type Rhythm = z.infer<typeof Rhythm>;

export const EMPTY_RHYTHM: Rhythm = {
  all: [],
  sessions: []
};

export function addGap({ rhythm, key, gap }: { rhythm: Rhythm; key: string; gap: number }) {
  const own = rhythm.sessions.find(session => session.key === key)?.gaps ?? [];
  const others = rhythm.sessions.filter(session => session.key !== key);
  return {
    all: [...rhythm.all, gap].slice(-KEPT_GAPS),
    sessions: [
      ...others,
      {
        key,
        gaps: [...own, gap].slice(-KEPT_GAPS)
      }
    ].slice(-KEPT_SESSIONS)
  } satisfies Rhythm;
}

/** The gap `GAP_QUANTILE` of the weight is no longer than, newer gaps weighing
 *  more. */
function weightedQuantile(gaps: readonly number[]) {
  const weighted = gaps.map((gap, i) => ({
    gap,
    weight: OLDER_GAP_WEIGHT ** (gaps.length - 1 - i)
  }));
  let total = 0;
  for (const { weight } of weighted) {
    total += weight;
  }

  let reached = 0;
  for (const { gap, weight } of weighted.toSorted((first, second) => first.gap - second.gap)) {
    reached += weight;

    const isQuantileReached = reached >= GAP_QUANTILE * total;
    if (isQuantileReached) {
      return gap;
    }
  }

  return null;
}

/** How long a session may go untouched before the user is taken to have left it:
 *  its own rhythm, else the user's across sessions - null (no limit) while too
 *  little is known. The one home of the "unattended too long" rule. */
export function allowedUnattendedGap({ rhythm, key }: { rhythm: Rhythm; key: string }) {
  const own = rhythm.sessions.find(session => session.key === key)?.gaps ?? [];
  const gaps = own.length >= MINIMUM_GAPS ? own : rhythm.all;
  return gaps.length >= MINIMUM_GAPS ? weightedQuantile(gaps) : null;
}
