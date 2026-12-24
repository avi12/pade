// What the sessions the user continued cost the others - pure. Such a session is
// never slowed, so its spend comes off what the account may spend first and only
// the remainder is water-filled among the rest, which rest longer for it - all
// the way when nothing remains. Once its run ends it rejoins the level, and what
// it overspent is paid back by the usual even spread, itself included.

import { PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import type { RateOf } from "@/lib/usage/pacing/engine/rate/burn-rate";
import { leftToSpend } from "@/lib/usage/pacing/engine/rate/week-reset";

/** The share of their own load the other sessions keep, when the account must
 *  shed `shed` of all its load, and whether the continued ones leave nothing. */
export function remainderKeep({
  shed,
  exemptLoad,
  otherLoad
}: {
  shed: number;
  exemptLoad: number;
  otherLoad: number;
}) {
  if (exemptLoad <= 0) {
    return {
      keep: 1 - shed,
      isCrowdedOut: false
    };
  }

  const spare = (1 - shed) * (exemptLoad + otherLoad) - exemptLoad;
  const keep = otherLoad > 0 ? Math.min(1, Math.max(0, spare / otherLoad)) : 1;
  return {
    keep,
    isCrowdedOut: spare <= 0
  };
}

/** Whether the continued sessions alone spend all an account may: `keep` is the
 *  share of its whole spend the account may keep. */
export function isNothingLeft({
  keep,
  exemptLoad,
  totalLoad
}: {
  keep: number;
  exemptLoad: number;
  totalLoad: number;
}) {
  return exemptLoad > 0 && exemptLoad >= keep * totalLoad;
}

/** The first paced limit the continued sessions' own spend runs past before it
 *  resets, and when - null while they fit. `exemptShare` is their part of the
 *  account's pace. */
export function continuedOvershoot({
  account,
  now,
  rateOf,
  exemptShare
}: {
  account: AccountUsage;
  now: number;
  rateOf: RateOf;
  exemptShare: number;
}) {
  let first: {
    kind: PacedWindowKind;
    runOutAt: number;
  } | null = null;
  for (const window of account.windows) {
    const kind = PacedWindowKind.safeParse(window.kind);
    const rate = (rateOf(window) ?? 0) * exemptShare;
    const isUnjudged = !kind.success || rate <= 0;
    if (isUnjudged) {
      continue;
    }

    const runOutAt = now + Math.max(0, leftToSpend(window)) / rate;
    const isBeforeReset = runOutAt < usageResetTime(window.resetsAt);
    const isSooner = first === null || runOutAt < first.runOutAt;
    if (isBeforeReset && isSooner) {
      first = {
        kind: kind.data,
        runOutAt
      };
    }
  }

  return first;
}
