import { describe, expect, it } from "vitest";

import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import { continuedOvershoot, isNothingLeft, remainderKeep } from "@/lib/usage/pacing/engine/continued-charge";
import { assessPace } from "@/lib/usage/pacing/engine/usage-pace";

const NOW = Date.UTC(2026, 10, 7, 12);
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** 1% an hour: more than the 7% left holds for a day. */
const RATE = 1 / HOUR_MS;
/** A week past its 90% target: inside the headroom. */
const IN_HEADROOM_PERCENT = 93;

/** A week inside the headroom, a day from its reset. */
function headroomAccount({ multiplier }: { multiplier?: number } = {}) {
  return {
    plan: "Max",
    source: "test",
    credits: CreditsState.enum.off,
    windows: [
      {
        key: "seven_day",
        kind: UsageWindowKind.enum.weekly,
        label: "Weekly",
        utilization: IN_HEADROOM_PERCENT,
        resetsAt: new Date(NOW + DAY_MS).toISOString(),
        budget: 90,
        presenceMultiplier: multiplier
      }
    ]
  };
}

function keepIn(multiplier?: number) {
  return assessPace({
    account: headroomAccount({ multiplier }),
    now: NOW,
    isPaused: false,
    rateOf: () => RATE
  })?.keep;
}

describe("inside the headroom", () => {
  it("still rests the others while the pace, continued runs included, does not fit", () => {
    const keep = keepIn() ?? 1;
    expect(keep).toBeLessThan(0.95);
    const remainder = remainderKeep({
      shed: 1 - keep,
      exemptLoad: 10,
      otherLoad: 10
    });
    expect(remainder.keep).toBe(0);
    expect(remainder.isCrowdedOut).toBe(true);
  });

  it("is never overridden by the presence boost", () => {
    expect(keepIn(1.3)).toBe(keepIn());
  });
});

describe("remainderKeep", () => {
  it("is the plain share with nothing left alone", () => {
    expect(
      remainderKeep({
        shed: 0.4,
        exemptLoad: 0,
        otherLoad: 10
      })
    ).toEqual({
      keep: 0.6,
      isCrowdedOut: false
    });
  });

  it("says nothing remains once the continued load reaches what may be spent", () => {
    const load = {
      exemptLoad: 6,
      totalLoad: 10
    };
    expect(
      isNothingLeft({
        ...load,
        keep: 0.6
      })
    ).toBe(true);
    expect(
      isNothingLeft({
        ...load,
        keep: 0.7
      })
    ).toBe(false);
  });
});

describe("continuedOvershoot", () => {
  function overshoot(exemptShare: number) {
    return continuedOvershoot({
      account: headroomAccount(),
      now: NOW,
      rateOf: () => RATE,
      exemptShare
    });
  }

  it("says when the continued runs alone run past the limit", () => {
    const found = overshoot(1);
    expect(found?.kind).toBe("weekly");
    expect((found?.runOutAt ?? 0) - NOW).toBeLessThan(8 * HOUR_MS);
  });

  it("says nothing while they fit, or with none", () => {
    expect(overshoot(0.2)).toBeNull();
    expect(overshoot(0)).toBeNull();
  });
});
