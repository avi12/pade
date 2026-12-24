import { describe, expect, it } from "vitest";

import { burnRate, RATE_HISTORY_MS, withBurnReading } from "@/lib/usage/pacing/engine/rate/burn-rate";
import type { UsageSample } from "@/lib/usage/pacing/engine/rate/burn-rate";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RESETS_AT = "2026-12-28T00:00:00Z";
const WORK_MINUTES = 40;
const BREAK_MINUTES = 30;

/** One reading a minute while working, `WORK_MINUTES` on and `BREAK_MINUTES`
 *  off, a flat line throughout - a slow burn that no whole percent shows. */
function brokenUpWork(hours: number) {
  let samples: UsageSample[] = [];
  const rates: (number | null)[] = [];
  const cycle = (WORK_MINUTES + BREAK_MINUTES) * MINUTE_MS;
  for (let time = 0; time < hours * HOUR_MS; time += MINUTE_MS) {
    const isWorking = time % cycle < WORK_MINUTES * MINUTE_MS;
    if (!isWorking) {
      continue;
    }

    samples = withBurnReading({
      samples,
      reading: {
        at: time,
        utilization: 40,
        resetsAt: RESETS_AT
      }
    });
    rates.push(burnRate(samples));
  }

  return {
    samples,
    rates
  };
}

describe("withBurnReading", () => {
  it("measures a flat burn through work broken by breaks", () => {
    const { rates } = brokenUpWork(12);
    expect(rates.at(-1)).toBe(0);
  });

  it("keeps no more than the history's working time", () => {
    const { samples } = brokenUpWork(12);
    let working = 0;
    for (let i = 1; i < samples.length; i += 1) {
      const gap = samples[i].at - samples[i - 1].at;
      working += gap <= 5 * MINUTE_MS ? gap : 0;
    }

    expect(working).toBeLessThanOrEqual(RATE_HISTORY_MS + MINUTE_MS);
    expect(working).toBeGreaterThanOrEqual(RATE_HISTORY_MS - MINUTE_MS);
  });

  it("forgets readings over a day old", () => {
    const old = {
      at: 0,
      utilization: 10,
      resetsAt: RESETS_AT
    };
    const kept = withBurnReading({
      samples: [old],
      reading: {
        at: 25 * HOUR_MS,
        utilization: 12,
        resetsAt: RESETS_AT
      }
    });
    expect(kept).toHaveLength(1);
  });
});
