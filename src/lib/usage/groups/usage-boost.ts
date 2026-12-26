// A limited-time usage boost ("2x usage until Jan 3") as one limit row marks it:
// only while it runs, only on the session and weekly windows it multiplies, and
// "Up to 2x" on a window that resets after it ends.

import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { UsageWindowKind } from "@/lib/types/usage";
import { resetTimestamp, usageResetTime } from "@/lib/usage/groups/reset-time";

type UsageBoost = NonNullable<AccountUsage["boost"]>;

const BOOSTED_KINDS: ReadonlySet<UsageWindowKind> = new Set([
  UsageWindowKind.enum.session,
  UsageWindowKind.enum.weekly
]);

const NO_MARK = {
  mark: "",
  tooltip: ""
};

export function boostMark({
  boost,
  window,
  now
}: {
  boost: UsageBoost | null | undefined;
  window: UsageWindow;
  now: number;
}) {
  const isBoostable = Boolean(boost) && BOOSTED_KINDS.has(window.kind);
  if (!boost || !isBoostable) {
    return NO_MARK;
  }

  const startsAt = usageResetTime(boost.from);
  const endsAt = usageResetTime(boost.to);
  const isRunning = startsAt <= now && now < endsAt;
  if (!isRunning) {
    return NO_MARK;
  }

  const endsAtText = resetTimestamp(boost.to);
  const resetsAt = usageResetTime(window.resetsAt);
  const isOutlasted = Number.isFinite(resetsAt) && resetsAt > endsAt;
  if (isOutlasted) {
    return {
      mark: boost.partialLabel ?? boost.label,
      tooltip: `${boost.label} usage ends ${endsAtText}, before this window resets`
    };
  }

  return {
    mark: boost.label,
    tooltip: `Your usage goes ${boost.label} as far until ${endsAtText}`
  };
}
