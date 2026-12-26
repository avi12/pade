// What a session spends while unthrottled - pure. The level usage pacing shares
// out (`engine/water-level`) is measured against demand, not against what a
// throttled session happens to burn: one just rested or held would otherwise
// look light, escape the level and shrink everyone else's.
//
// A measured burn is averaged over the whole window, rests included, so it is
// scaled up to the time the session was not resting. A held subagent's burn is
// scaled up by what its hold saves, never past what it was seen to spend before.
// With too little unrested time to say, the last demand stands.

import { holdSaving } from "@/lib/usage/pacing/engine/steps/subagent-steps";
import { MEASURED_BURN_WINDOW_MS } from "@/lib/usage/pacing/session-control/load/burn-split";
import type { MeasuredBurn } from "@/lib/usage/pacing/session-control/load/burn-split";

/** The least unrested time a window needs to say what the session spends. */
const MINIMUM_UNRESTED_MS = MEASURED_BURN_WINDOW_MS / 4;

/** One rest or stop of a session; `until` is null while it lasts. */
export interface Rest {
  from: number;
  until: number | null;
}

/** A session's demand: its own and each running subagent's. */
export type Demand = Pick<MeasuredBurn, "own" | "subagents">;

/** A session's whole demand, its subagents' included. */
export function totalDemand(demand: Demand) {
  let total = demand.own;
  for (const subagent of demand.subagents) {
    total += subagent.load;
  }

  return total;
}

/** How much of the measured window ending at `now` the session rested. */
function restedMs({ rests, now }: { rests: readonly Rest[]; now: number }) {
  const start = now - MEASURED_BURN_WINDOW_MS;
  let rested = 0;
  for (const rest of rests) {
    rested += Math.max(0, Math.min(now, rest.until ?? now) - Math.max(start, rest.from));
  }

  return Math.min(MEASURED_BURN_WINDOW_MS, rested);
}

/** The session's demand from this reading, or the remembered one while its
 *  rests leave too little to read - null when nothing says. */
export function demandFrom({
  measured,
  rests,
  holds,
  remembered,
  now
}: {
  measured: Demand | null;
  rests: readonly Rest[];
  /** Each held subagent's hold in seconds, by its id. */
  holds: ReadonlyMap<string, number>;
  remembered: Demand | undefined;
  now: number;
}) {
  const rested = restedMs({
    rests,
    now
  });
  const unrested = MEASURED_BURN_WINDOW_MS - rested;
  const isUnreadable = measured === null || unrested < MINIMUM_UNRESTED_MS;
  if (isUnreadable) {
    return rested > 0 ? (remembered ?? null) : null;
  }

  const scale = MEASURED_BURN_WINDOW_MS / unrested;
  return {
    own: measured.own * scale,
    subagents: measured.subagents.map(subagent => {
      const burned = subagent.load * scale;
      const holdSeconds = holds.get(subagent.id);
      if (holdSeconds === undefined) {
        return {
          ...subagent,
          load: burned
        };
      }

      const unheld = burned / (1 - holdSaving(holdSeconds));
      const before = remembered?.subagents.find(each => each.id === subagent.id)?.load;
      return {
        ...subagent,
        load: before === undefined ? unheld : Math.min(unheld, Math.max(burned, before))
      };
    })
  } satisfies Demand;
}

/** What a working session spends now: its `load`, but at least its demand while
 *  a rest it came back from is still inside the measured window - its burn,
 *  averaged across that rest, reads far below its spend, so a session the user
 *  just continued would barely be charged and the others would not rest for it. */
export function loadAfterRest({
  load,
  demand,
  rests,
  now
}: {
  load: number;
  demand: Demand | undefined;
  rests: readonly Rest[];
  now: number;
}) {
  const windowStart = now - MEASURED_BURN_WINDOW_MS;
  const isBackFromRest = rests.some(rest => rest.until !== null && rest.until > windowStart);
  if (!isBackFromRest || demand === undefined) {
    return load;
  }

  return Math.max(load, totalDemand(demand));
}
