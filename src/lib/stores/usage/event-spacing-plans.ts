// The spacing plans of the event under way (`engine/event-spacing`), one per
// paced window of an account, in localStorage: every window of the app paces
// along the same line, and a reload keeps it.

import type { BusyStretch } from "@/lib/types/calendar";
import { SpacingPlan } from "@/lib/types/spacing";
import type { AccountUsage } from "@/lib/types/usage";
import { isPlanFor, replanned } from "@/lib/usage/pacing/engine/event-spacing";
import { spacingPlanOf } from "@/lib/usage/pacing/engine/usage-pace";
import type { RateOf } from "@/lib/usage/pacing/engine/usage-pace";
import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { z } from "@/lib/zod";

const STORAGE_KEY = "pade.usage-pacing-spacing";

const Plans = z.record(z.string(), SpacingPlan);

function planKey({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return `${accountKey}:${windowKey}`;
}

function storedPlans() {
  return (
    readStoredJson({
      key: STORAGE_KEY,
      schema: Plans
    }) ?? {}
  );
}

/** Forget an account's plans - no event to spread over, so what was really
 *  spent is all that carries on. */
export function dropSpacing(accountKey: string) {
  const plans = Object.entries(storedPlans());
  const kept = plans.filter(([key]) => !key.startsWith(`${accountKey}:`));
  if (kept.length < plans.length) {
    writeStoredJson({
      key: STORAGE_KEY,
      value: Object.fromEntries(kept)
    });
  }
}

/** `account` with each window's standing plan on it, for `event`. */
export function withSpacing({
  accountKey,
  account,
  event
}: {
  accountKey: string;
  account: AccountUsage;
  event: BusyStretch;
}) {
  const plans = storedPlans();
  return {
    ...account,
    windows: account.windows.map(window => {
      const plan =
        plans[
          planKey({
            accountKey,
            windowKey: window.key
          })
        ];
      const isStanding =
        plan !== undefined &&
        isPlanFor({
          plan,
          eventEnd: event.end,
          resetsAt: window.resetsAt
        });
      return isStanding
        ? {
            ...window,
            spacing: plan
          }
        : window;
    })
  };
}

/** Draw a line for each paced window that has none yet for `event`, and redraw
 *  one the spend has fallen behind. */
export function planSpacing({
  accountKey,
  account,
  event,
  rateOf
}: {
  accountKey: string;
  account: AccountUsage;
  event: BusyStretch;
  rateOf: RateOf;
}) {
  const plans = storedPlans();
  let isChanged = false;
  for (const window of withSpacing({
    accountKey,
    account,
    event
  }).windows) {
    const rate = rateOf(window);
    if (rate === null) {
      continue;
    }

    const standing = window.spacing;
    const plan =
      standing === undefined
        ? spacingPlanOf({
            window,
            rate,
            eventEnd: event.end,
            now: Date.now()
          })
        : replanned({
            plan: standing,
            used: window.utilization,
            at: Date.now()
          });
    if (plan !== null && plan !== standing) {
      plans[
        planKey({
          accountKey,
          windowKey: window.key
        })
      ] = plan;
      isChanged = true;
    }
  }

  if (isChanged) {
    writeStoredJson({
      key: STORAGE_KEY,
      value: plans
    });
  }
}
