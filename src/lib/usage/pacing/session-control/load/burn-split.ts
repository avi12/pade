// A session's measured burn, split into its own share and each still-running
// subagent's - pure: priced (`token-price`) tokens per minute over the
// measuring window. A subagent that has finished stays in the session's own
// share - what it spent was the session's turn. `measured-burn` reads the
// token usage this splits.

import type { SessionTokenUsage } from "@/lib/types/agent";
import { MILLISECONDS_PER_MINUTE } from "@/lib/usage/pacing/engine/steps/pacing-policy";
import { weightedTokens } from "@/lib/usage/pacing/engine/steps/token-price";

/** How far back a session's burn is measured: a few turns and the subagents
 *  they ran, yet short enough to follow a model or effort switch soon after. */
const MEASURED_BURN_WINDOW_MINUTES = 20;
export const MEASURED_BURN_WINDOW_MS = MEASURED_BURN_WINDOW_MINUTES * MILLISECONDS_PER_MINUTE;
/** A subagent whose transcript was written this recently is still running -
 *  a long tool call can keep one quiet this long, no longer. */
export const RUNNING_SUBAGENT_MS = 3 * MILLISECONDS_PER_MINUTE;

/** A session's measured burn, split into its own share and each running
 *  subagent's, in priced tokens per minute over the window - null when nothing
 *  was spent. */
export function splitBurn({ usage, now }: { usage: SessionTokenUsage; now: number }) {
  let own = weightedTokens(usage.own) / MEASURED_BURN_WINDOW_MINUTES;
  const running = [];
  for (const subagent of usage.subagents) {
    const load = weightedTokens(subagent.usage) / MEASURED_BURN_WINDOW_MINUTES;
    const isRunning = now - subagent.writtenAt <= RUNNING_SUBAGENT_MS;
    if (!isRunning) {
      own += load;
      continue;
    }

    running.push({
      id: subagent.id,
      description: subagent.description,
      load
    });
  }

  let total = own;
  for (const subagent of running) {
    total += subagent.load;
  }

  return total > 0
    ? {
        total,
        own,
        subagents: running
      }
    : null;
}

export type MeasuredBurn = NonNullable<ReturnType<typeof splitBurn>>;
