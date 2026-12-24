// The weekly usage target the user chose: how much of the weekly limit pacing
// spends by its reset, the rest being the headroom. A week that had already
// passed the chosen target when it was chosen keeps only the smallest headroom
// (and one past even that rations what is left); the target takes over at that
// limit's next reset.

import { PACED_WINDOW_MS, PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { z } from "@/lib/zod";

const MINIMUM_WEEKLY_HEADROOM_PERCENTAGE = 5;
export const MAXIMUM_WEEKLY_TARGET_PERCENTAGE = 100 - MINIMUM_WEEKLY_HEADROOM_PERCENTAGE;
export const MINIMUM_WEEKLY_TARGET_PERCENTAGE = 5;
export const DEFAULT_WEEKLY_TARGET_PERCENTAGE = 90;
/** A vendor re-stamps a reset a little differently on each read. */
const RESET_JITTER_MS = 60_000;
/** A week past even the smallest headroom may spend all that is left. */
export const RATIONED_BUDGET_PERCENTAGE = 100;

export const WeeklyTargetPercentage = z.coerce
  .number()
  .int()
  .min(MINIMUM_WEEKLY_TARGET_PERCENTAGE)
  .max(MAXIMUM_WEEKLY_TARGET_PERCENTAGE);

export const WeeklyTarget = z.object({
  percentage: WeeklyTargetPercentage,
  chosenAt: z.number(),
  /** Per weekly limit (`agent:key`), decided at its first reading since the
   *  choice: the week the target waits out and what that week may spend, or an
   *  empty reset when the target applies at once. */
  decided: z.record(
    z.string(),
    z.object({
      heldReset: z.string(),
      heldBudget: z.number()
    })
  )
});

export type WeeklyTarget = z.infer<typeof WeeklyTarget>;

interface AgentReading {
  agent: string;
  account: AccountUsage;
}

function limitName({ agent, window }: { agent: string; window: UsageWindow }) {
  return `${agent}:${window.key}`;
}

/** What the choice means for `window`. Only a week already running when the
 *  target was chosen, and past it, is waited out. */
function decisionFor({ target, window }: { target: WeeklyTarget; window: UsageWindow }) {
  const resetAt = usageResetTime(window.resetsAt);
  const isRunningAtChoice = resetAt - PACED_WINDOW_MS[PacedWindowKind.enum.weekly] < target.chosenAt;
  const isPastTarget = window.utilization > target.percentage;
  const isPastSmallestHeadroom = window.utilization > MAXIMUM_WEEKLY_TARGET_PERCENTAGE;
  const isHeld = isRunningAtChoice && isPastTarget;
  return {
    heldReset: isHeld ? (window.resetsAt ?? "") : "",
    heldBudget: isPastSmallestHeadroom ? RATIONED_BUDGET_PERCENTAGE : MAXIMUM_WEEKLY_TARGET_PERCENTAGE
  };
}

/** `target` with every not-yet-decided weekly limit of a reading decided, or
 *  `target` itself when there was none. */
export function decideWeeklyTarget({ target, agent, account }: AgentReading & { target: WeeklyTarget }) {
  const undecided = account.windows.filter(
    window =>
      window.kind === "weekly" &&
      target.decided[
        limitName({
          agent,
          window
        })
      ] === undefined
  );
  if (undecided.length === 0) {
    return target;
  }

  const decided = { ...target.decided };
  for (const window of undecided) {
    decided[
      limitName({
        agent,
        window
      })
    ] = decisionFor({
      target,
      window
    });
  }

  return {
    ...target,
    decided
  };
}

/** The share of a weekly limit to spend by its reset under `target`. */
export function weeklyBudget({ target, agent, window }: { target: WeeklyTarget; agent: string; window: UsageWindow }) {
  const decision =
    target.decided[
      limitName({
        agent,
        window
      })
    ];
  if (decision === undefined) {
    return target.percentage;
  }

  const drift = usageResetTime(decision.heldReset) - usageResetTime(window.resetsAt);
  const isStillThatWeek = Math.abs(drift) < RESET_JITTER_MS;
  return isStillThatWeek ? decision.heldBudget : target.percentage;
}

/** A reading with each weekly limit carrying its budget, for pacing to spread. */
export function withWeeklyBudgets({ target, agent, account }: AgentReading & { target: WeeklyTarget }) {
  return {
    ...account,
    windows: account.windows.map(window =>
      window.kind === "weekly"
        ? {
            ...window,
            budget: weeklyBudget({
              target,
              agent,
              window
            })
          }
        : window
    )
  };
}
