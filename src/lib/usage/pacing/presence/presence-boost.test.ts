import { describe, expect, it } from "vitest";

import { AbsenceSource } from "@/lib/types/absence";
import { PresenceDistrust } from "@/lib/types/presence";
import type { PresenceReading } from "@/lib/types/presence";
import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import type { UsageWindow } from "@/lib/types/usage";
import { assessPace, presenceEffect } from "@/lib/usage/pacing/engine/usage-pace";
import {
  isPaceTooHigh,
  presenceMultiplier,
  presenceStatus,
  windowsHistoryNote,
  withPresenceBoost
} from "@/lib/usage/pacing/presence/presence-boost";

const NOW = new Date(2026, 9, 15, 12, 0, 0, 0).getTime();
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const BOOST = 50;
const TARGET = 90;
/** How far the boost may move a week's total, in percent of the window. */
const DRIFT_PERCENT = 0.5;
/** The target plus the little the burst allowance runs ahead of it. */
const LAST_STRETCH_CEILING = TARGET + 3;
/** A demand no pace can keep up with, in percent per millisecond. */
const HEAVY_RATE = 2 / HOUR_MS;
const SIMULATION_STEP_MS = HOUR_MS / 4;
/** The last stretch, where pacing lands on the limit and no boost applies. */
const FINAL_STRETCH_MS = 8 * HOUR_MS;
const HOURS_AT_THE_COMPUTER = 8;

function trusted({ isPresent, expectedShare }: { isPresent: boolean; expectedShare: number }) {
  return {
    isPresent,
    distrust: null,
    unplannedAwayShare: 1 - expectedShare,
    absences: []
  } satisfies PresenceReading;
}

function usageWindow({
  utilization,
  resetsIn,
  kind = UsageWindowKind.enum.weekly,
  budget,
  multiplier
}: {
  utilization: number;
  resetsIn: number;
  kind?: UsageWindow["kind"];
  budget?: number;
  multiplier?: number;
}) {
  return {
    key: kind,
    kind,
    label: kind,
    utilization,
    resetsAt: new Date(NOW + resetsIn).toISOString(),
    budget,
    presenceMultiplier: multiplier
  };
}

function account(windows: UsageWindow[]) {
  return {
    windows,
    plan: "Max",
    source: "test",
    credits: CreditsState.enum.off
  };
}

/** The share of `HEAVY_RATE` a window lets its account keep. */
function keepOf({ window, now = NOW }: { window: UsageWindow; now?: number }) {
  return assessPace({
    account: account([window]),
    now,
    isPaused: true,
    rateOf: () => HEAVY_RATE
  })?.keep;
}

function applied(multiplier: number) {
  return {
    bar: null,
    multiplier
  };
}

describe("presenceMultiplier", () => {
  function multiplier(reading: PresenceReading | null) {
    return presenceMultiplier({
      reading,
      boostPercentage: BOOST
    });
  }

  it("runs faster while away and slower while present", () => {
    expect(
      multiplier(
        trusted({
          isPresent: false,
          expectedShare: 0.33
        })
      )
    ).toBeCloseTo(1.5 / 1.335);
    expect(
      multiplier(
        trusted({
          isPresent: true,
          expectedShare: 0.33
        })
      )
    ).toBeCloseTo(1 / 1.335);
  });

  it("spans the extremes of the time still ahead", () => {
    const cases = [
      [false, 1, 1.5],
      [false, 0, 1],
      [true, 1, 1],
      [true, 0, 1 / 1.5]
    ] as const;
    for (const [isPresent, expectedShare, expected] of cases) {
      const reading = trusted({
        isPresent,
        expectedShare
      });
      expect(multiplier(reading)).toBeCloseTo(expected);
    }
  });

  it("is exactly 1 with no reading and with every distrusted signal", () => {
    expect(multiplier(null)).toBe(1);
    for (const reason of PresenceDistrust.options) {
      const reading = {
        isPresent: null,
        distrust: reason,
        unplannedAwayShare: 0,
        absences: []
      };
      expect(multiplier(reading)).toBe(1);
      expect(
        presenceStatus({
          reading,
          effect: applied(1)
        })
      ).toMatch(/so pacing runs as usual$/);
    }
  });

  it("says what it is doing", () => {
    function status(isPresent: boolean) {
      const reading = trusted({
        isPresent,
        expectedShare: 0.33
      });
      return presenceStatus({
        reading,
        effect: applied(multiplier(reading))
      });
    }

    expect(status(false)).toBe("You're away: +12% pace");
    expect(status(true)).toBe("You're here: 25% slower");
  });

  it("shows no percentage where no multiplier applies", () => {
    const reading = trusted({
      isPresent: false,
      expectedShare: 0.33
    });
    function statusOf({ utilization, resetsIn, budget }: { utilization: number; resetsIn: number; budget: number }) {
      return presenceStatus({
        reading,
        effect: presenceEffect({
          window: usageWindow({
            utilization,
            resetsIn,
            budget,
            multiplier: multiplier(reading)
          }),
          rate: HEAVY_RATE,
          now: NOW
        })
      });
    }

    const barred = [
      statusOf({
        utilization: 80,
        resetsIn: FINAL_STRETCH_MS / 2,
        budget: TARGET
      }),
      statusOf({
        utilization: 98,
        resetsIn: 3 * DAY_MS,
        budget: 100
      }),
      statusOf({
        utilization: 92,
        resetsIn: DAY_MS,
        budget: TARGET
      })
    ];
    expect(barred).toEqual([
      "Close to the reset, so pacing runs as usual",
      "This week is down to its last percent, so pacing runs as usual",
      "Past your weekly target, so pacing runs as usual"
    ]);
    expect(
      statusOf({
        utilization: 56,
        resetsIn: 3.5 * DAY_MS,
        budget: TARGET
      })
    ).toBe("You're away: +12% pace");
  });

  it("boosts weekly windows only", () => {
    const boosted = withPresenceBoost({
      account: account([
        usageWindow({
          utilization: 10,
          resetsIn: DAY_MS,
          kind: UsageWindowKind.enum.session
        }),
        usageWindow({
          utilization: 10,
          resetsIn: DAY_MS
        })
      ]),
      boostPercentage: BOOST,
      readingOf: () =>
        trusted({
          isPresent: false,
          expectedShare: 1
        })
    });
    expect(boosted.windows.map(window => window.presenceMultiplier)).toEqual([undefined, 1.5]);
  });
});

describe("pacing under the presence boost", () => {
  const midWeek = {
    utilization: 60,
    resetsIn: 3.5 * DAY_MS
  };

  it("scales what a weekly window may spend", () => {
    const plain = keepOf({ window: usageWindow(midWeek) }) ?? 0;
    for (const multiplier of [1.2, 0.8]) {
      const boosted = keepOf({
        window: usageWindow({
          ...midWeek,
          multiplier
        })
      });
      expect(boosted).toBeCloseTo(plain * multiplier);
    }
  });

  it("applies in full with the burst allowance untouched", () => {
    const onPace = {
      utilization: 45,
      resetsIn: 3.5 * DAY_MS
    };
    const plain = keepOf({ window: usageWindow(onPace) }) ?? 0;
    const boosted = keepOf({
      window: usageWindow({
        ...onPace,
        multiplier: 1.1
      })
    });
    expect(boosted).toBeCloseTo(plain * 1.1);
  });

  it("changes nothing for a 5-hour window, a rationed week or the last stretch", () => {
    const untouched = [
      {
        utilization: 60,
        resetsIn: 3 * HOUR_MS,
        kind: UsageWindowKind.enum.session
      },
      {
        ...midWeek,
        utilization: 98,
        budget: 100
      },
      {
        utilization: 80,
        resetsIn: FINAL_STRETCH_MS / 2
      }
    ];
    for (const window of untouched) {
      expect(
        keepOf({
          window: usageWindow({
            ...window,
            multiplier: 1.5
          })
        })
      ).toBe(keepOf({ window: usageWindow(window) }));
    }
  });

  /** A week of heavy demand, spending all pacing allows, up to its last
   *  stretch; present `HOURS_AT_THE_COMPUTER` of every day. */
  function simulatedWeek(multiplierOf: (isPresent: boolean) => number | undefined) {
    let used = 0;
    for (let elapsed = 0; elapsed < WEEK_MS - FINAL_STRETCH_MS; elapsed += SIMULATION_STEP_MS) {
      const isPresent = (elapsed % DAY_MS) / HOUR_MS < HOURS_AT_THE_COMPUTER;
      const keep =
        keepOf({
          window: usageWindow({
            utilization: used,
            resetsIn: WEEK_MS - elapsed,
            budget: TARGET,
            multiplier: multiplierOf(isPresent)
          })
        }) ?? 1;
      used += Math.min(1, keep) * HEAVY_RATE * SIMULATION_STEP_MS;
    }

    return used;
  }

  function multiplierAt({ isPresent, expectedShare }: { isPresent: boolean; expectedShare: number }) {
    return presenceMultiplier({
      reading: trusted({
        isPresent,
        expectedShare
      }),
      boostPercentage: BOOST
    });
  }

  // Under this demand today's pacing is itself a little ahead of the target
  // going into the last stretch (its burst allowance); the boost is held to that.
  it("leaves the week's total where today's pacing puts it", () => {
    const plain = simulatedWeek(() => undefined);
    const learned = simulatedWeek(isPresent =>
      multiplierAt({
        isPresent,
        expectedShare: HOURS_AT_THE_COMPUTER / 24
      })
    );
    // A share learned entirely wrong boosts all the time away, and still the
    // total barely moves: what is spent early comes off what is left.
    const mistaken = simulatedWeek(isPresent =>
      multiplierAt({
        isPresent,
        expectedShare: 1
      })
    );
    expect(Math.abs(learned - plain)).toBeLessThan(DRIFT_PERCENT);
    expect(Math.abs(mistaken - plain)).toBeLessThan(DRIFT_PERCENT);
    expect(Math.max(plain, learned, mistaken)).toBeLessThan(LAST_STRETCH_CEILING);
  });

  it("is identical to today with the multiplier absent or 1", () => {
    expect(simulatedWeek(() => 1)).toBe(simulatedWeek(() => undefined));
  });
});

describe("a pace too high for the boost", () => {
  const away = trusted({
    isPresent: false,
    expectedShare: 0.33
  });
  /** The away multiplier at this share: where the boosted edge lies. */
  const edge = presenceMultiplier({
    reading: {
      ...away,
      isPresent: false
    },
    boostPercentage: BOOST
  });

  function isTooHigh({ rate, hasBeenTooHigh = false }: { rate: number; hasBeenTooHigh?: boolean }) {
    return isPaceTooHigh({
      hasBeenTooHigh,
      rate,
      allowance: 1,
      reading: away,
      boostPercentage: BOOST
    });
  }

  it("leaves the boost on within the boosted allowance", () => {
    expect(isTooHigh({ rate: edge })).toBe(false);
  });

  it("drops it above, and takes it back only within the unboosted one", () => {
    expect(isTooHigh({ rate: edge + 0.01 })).toBe(true);
    expect(
      isTooHigh({
        rate: 1.05,
        hasBeenTooHigh: true
      })
    ).toBe(true);
    expect(
      isTooHigh({
        rate: 1,
        hasBeenTooHigh: true
      })
    ).toBe(false);
  });

  it("says why", () => {
    expect(
      presenceStatus({
        reading: away,
        effect: applied(1),
        isTooHigh: true
      })
    ).toMatch(/pace is too high/);
  });
});

describe("windowsHistoryNote", () => {
  const absence = {
    start: NOW,
    end: NOW + HOUR_MS,
    confidence: 0.5
  };

  it("says so only when Windows' history is part of the forecast", () => {
    const own = {
      ...absence,
      source: AbsenceSource.enum.habit
    };
    const windows = {
      ...absence,
      source: AbsenceSource.enum.windowsHistory
    };
    expect(windowsHistoryNote([own])).toBeNull();
    expect(windowsHistoryNote([own, windows])).toContain("Windows");
    expect(windowsHistoryNote()).toBeNull();
  });
});
