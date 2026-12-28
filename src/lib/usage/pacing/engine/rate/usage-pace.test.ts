import { describe, expect, it } from "vitest";

import { PacedWindowKind } from "@/lib/types/pacing";
import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import type { UsageWindow } from "@/lib/types/usage";
import {
  burnRate,
  dailyRate,
  dayLongPace,
  pastTargetRate,
  projectedRate,
  withDailyReading
} from "@/lib/usage/pacing/engine/rate/burn-rate";
import type { UsageSample } from "@/lib/usage/pacing/engine/rate/burn-rate";
import { lastPacedReset, reportedPacedKinds } from "@/lib/usage/pacing/engine/rate/paced-windows";
import {
  assessPace,
  hasRoomToSpare,
  isForecastOverPace,
  paceForecasts
} from "@/lib/usage/pacing/engine/rate/usage-pace";
import { isOutOfRoom, slowRestUntil, workRhythm } from "@/lib/usage/pacing/engine/steps/work-rhythm";

const NOW = new Date(2026, 9, 15, 12, 0, 0, 0).getTime();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEKLY_RESET = new Date(NOW + 2 * DAY_MS).toISOString();

/** A burn rate in the formula's units, from percent per hour. */
function perHour(percentage: number) {
  return percentage / HOUR_MS;
}

function sessionWindow({ utilization, resetsIn }: { utilization: number; resetsIn: number }) {
  return {
    key: "five_hour",
    kind: UsageWindowKind.enum.session,
    label: "Session",
    utilization,
    resetsAt: new Date(NOW + resetsIn).toISOString()
  } satisfies UsageWindow;
}

function weeklyWindow({ utilization, resetsIn }: { utilization: number; resetsIn: number }) {
  return {
    key: "seven_day",
    kind: UsageWindowKind.enum.weekly,
    label: "Weekly",
    utilization,
    resetsAt: new Date(NOW + resetsIn).toISOString()
  } satisfies UsageWindow;
}

function account(windows: UsageWindow[]) {
  return {
    windows,
    plan: "Max",
    source: "test",
    credits: CreditsState.enum.off
  };
}

/** One reading a minute, rising `rise` percent each. */
function readings({ minutes, rise, resetsAt = "reset" }: { minutes: number; rise: number; resetsAt?: string }) {
  return Array.from({ length: minutes + 1 }, (_, i) => ({
    at: NOW + i * MINUTE_MS,
    utilization: 60 + i * rise,
    resetsAt
  })) satisfies UsageSample[];
}

describe("burnRate", () => {
  function percentPerHour(samples: UsageSample[]) {
    const rate = burnRate(samples);
    return rate === null ? null : rate * HOUR_MS;
  }

  it("measures how fast a window rises while its agents work", () => {
    expect(
      percentPerHour(
        readings({
          minutes: 12,
          rise: 0.5
        })
      )
    ).toBeCloseTo(30);
  });

  /** One reading a minute of a window read in whole percents, burning
   *  `percentPerHour` - the flat steps a real window shows. */
  function wholePercentReadings({
    minutes,
    burn,
    startsAt = 0.5
  }: {
    minutes: number;
    burn: number;
    startsAt?: number;
  }) {
    return Array.from({ length: minutes + 1 }, (_, i) => ({
      at: NOW + i * MINUTE_MS,
      utilization: Math.floor(90 + startsAt + (burn * i) / 60),
      resetsAt: "reset"
    })) satisfies UsageSample[];
  }

  it("reads a slow burn tick to tick, not as the flat line most windows show", () => {
    // 0.7% an hour crosses a whole percent about every 86 minutes.
    expect(
      percentPerHour(
        wholePercentReadings({
          minutes: 180,
          burn: 0.7
        })
      )
    ).toBeCloseTo(0.7, 1);
  });

  it("names no rate from a flat stretch too short to show a tick", () => {
    expect(
      burnRate(
        wholePercentReadings({
          minutes: 45,
          burn: 0.7,
          startsAt: 0
        })
      )
    ).toBeNull();
  });

  it("calls the burn nothing only after two hours without a tick", () => {
    expect(
      burnRate(
        readings({
          minutes: 120,
          rise: 0
        })
      )
    ).toBe(0);
  });

  it("waits for ten minutes of working time before naming a rate", () => {
    expect(
      burnRate(
        readings({
          minutes: 9,
          rise: 0.5
        })
      )
    ).toBeNull();
  });

  it("counts readings whose reset time differs only by the vendor's jitter as one window", () => {
    const jittered = readings({
      minutes: 12,
      rise: 0.5,
      resetsAt: "2026-11-14T00:59:59.533870+00:00"
    }).map((sample, i) => ({
      ...sample,
      resetsAt: `2026-11-14T00:59:59.${String(500000 + i * 7919).padStart(6, "0")}+00:00`
    }));
    expect(percentPerHour(jittered)).toBeCloseTo(30);
  });

  it("still tells a new window from the old one by hours", () => {
    const old = readings({
      minutes: 10,
      rise: 0.5,
      resetsAt: "2026-11-14T00:59:59.533870+00:00"
    });
    const next = {
      at: (old.at(-1)?.at ?? NOW) + MINUTE_MS,
      utilization: 1,
      resetsAt: "2026-11-14T05:59:59.533870+00:00"
    };
    expect(percentPerHour([...old, next])).toBeCloseTo(30);
  });

  it("leaves idle gaps and a new window out of the measure", () => {
    const working = readings({
      minutes: 10,
      rise: 0.5
    });
    const afterIdleHour = working.map(sample => ({
      ...sample,
      at: sample.at + HOUR_MS,
      utilization: sample.utilization + 5
    }));
    const lastWorking = afterIdleHour.at(-1) ?? working[0];
    const nextWindow = {
      at: lastWorking.at + MINUTE_MS,
      utilization: 1,
      resetsAt: "next"
    };
    expect(percentPerHour([...working, ...afterIdleHour, nextWindow])).toBeCloseTo(30);
  });
});

describe("lastPacedReset", () => {
  it("holds a skip until the last paced window resets", () => {
    expect(
      lastPacedReset(
        account([
          sessionWindow({
            utilization: 40,
            resetsIn: 3 * HOUR_MS
          }),
          weeklyWindow({
            utilization: 94,
            resetsIn: 30 * HOUR_MS
          })
        ])
      )
    ).toBe(NOW + 30 * HOUR_MS);
  });

  it("knows no reset without a reading", () => {
    expect(lastPacedReset(null)).toBeNull();
  });
});

describe("reportedPacedKinds", () => {
  it("leaves out a session limit the plan doesn't report", () => {
    expect(
      reportedPacedKinds(
        account([
          weeklyWindow({
            utilization: 30,
            resetsIn: 3 * DAY_MS
          })
        ])
      )
    ).toEqual([PacedWindowKind.enum.weekly]);
  });

  it("keeps both in their order when both are reported", () => {
    expect(
      reportedPacedKinds(
        account([
          weeklyWindow({
            utilization: 30,
            resetsIn: 3 * DAY_MS
          }),
          sessionWindow({
            utilization: 70,
            resetsIn: 3 * HOUR_MS
          })
        ])
      )
    ).toEqual(PacedWindowKind.options);
  });

  it("offers every paced window while there is no reading", () => {
    expect(reportedPacedKinds(null)).toEqual(PacedWindowKind.options);
  });
});

/** A week three and a half days from its reset, its even spend at 50%. */
const MID_WEEK_MS = 3.5 * DAY_MS;

describe("assessPace", () => {
  function assess({
    windows,
    rate,
    isPaused = false
  }: {
    windows: UsageWindow[];
    rate: number | null;
    isPaused?: boolean;
  }) {
    return assessPace({
      account: account(windows),
      now: NOW,
      isPaused,
      rateOf: () => rate
    });
  }

  function midWeek(utilization: number) {
    return [
      weeklyWindow({
        utilization,
        resetsIn: MID_WEEK_MS
      })
    ];
  }

  it("lets one session's burst through while the allowance covers it", () => {
    expect(
      assess({
        windows: midWeek(50),
        rate: perHour(1)
      })
    ).toBeNull();
  });

  it("slows several sessions bursting at once to the share the week can keep", () => {
    const pace = assess({
      windows: midWeek(50),
      rate: perHour(4)
    });
    // (40% left of the 90% budget over 84h + the 5% allowance left over
    // 8 h) / 4% an hour
    expect(pace?.keep).toBeCloseTo(0.2753, 4);
    expect(pace?.kind).toBe(PacedWindowKind.enum.weekly);
  });

  it("has no usage level below which it looks away", () => {
    const pace = assess({
      windows: [
        weeklyWindow({
          utilization: 5,
          resetsIn: 6.5 * DAY_MS
        })
      ],
      rate: perHour(4)
    });
    expect(pace?.keep).toBeCloseTo(0.4487, 4);
  });

  it("spreads what is left over the time left once the allowance is spent, without stopping", () => {
    const pace = assess({
      windows: midWeek(60),
      rate: perHour(1)
    });
    expect(pace?.keep).toBeCloseTo(30 / 84, 4);
    expect(pace?.window.utilization).toBe(60);
  });

  it("stops only when not even the slowest rhythm fits what is left", () => {
    function isStoppedAt({ utilization, resetsIn = 3 * DAY_MS }: { utilization: number; resetsIn?: number }) {
      return isOutOfRoom({
        window: weeklyWindow({
          utilization,
          resetsIn
        }),
        rate: perHour(60),
        now: NOW
      });
    }

    // At a percent a minute a shortest stretch of work spends 5%.
    expect(isStoppedAt({ utilization: 94 })).toBe(false);
    expect(isStoppedAt({ utilization: 96 })).toBe(true);
    // With the reset near, a rest can still land on the limit.
    expect(
      isStoppedAt({
        utilization: 99,
        resetsIn: HOUR_MS
      })
    ).toBe(false);
    expect(
      isStoppedAt({
        utilization: 100,
        resetsIn: HOUR_MS
      })
    ).toBe(true);
  });

  it("scales the allowance's payout to a session window", () => {
    const pace = assess({
      windows: [
        sessionWindow({
          utilization: 50,
          resetsIn: 2.5 * HOUR_MS
        })
      ],
      rate: perHour(90)
    });
    // (50% over 2h 30m + the 10% allowance over a quarter hour) / 90% an hour
    expect(pace?.keep).toBeCloseTo(0.6889, 4);
  });

  it("leaves a little slack under on pace, so whole-percent jitter slows nothing", () => {
    expect(
      assess({
        windows: midWeek(45),
        rate: perHour(1.85)
      })
    ).toBeNull();
  });

  it("holds a paused session until its keep share is back to 1", () => {
    const pace = assess({
      windows: midWeek(45),
      rate: perHour(1.85),
      isPaused: true
    });
    expect(pace?.keep).toBeCloseTo(0.9653, 4);
    // ready once the 45% left of the budget over the time left reaches
    // 1.85 - 1.25 = 0.6% an hour
    expect(((pace?.readyAt ?? NOW) - NOW) / HOUR_MS).toBeCloseTo(84 - 45 / 0.6, 2);
  });

  it("keeps the weekly headroom spare: the even spend reaches 90% by the reset", () => {
    const pace = assess({
      windows: midWeek(45),
      rate: perHour(1.85)
    });
    expect(pace).toBeNull();
    const overBudget = assess({
      windows: [
        weeklyWindow({
          utilization: 90,
          resetsIn: DAY_MS
        })
      ],
      rate: perHour(1)
    });
    expect(overBudget?.keep).toBe(0);
  });

  it("lets a paused session of an overspent week go within hours, as its even spend catches up", () => {
    const pace = assess({
      windows: midWeek(60),
      rate: perHour(1),
      isPaused: true
    });
    const readyIn = (pace?.readyAt ?? NOW) - NOW;
    expect(readyIn).toBeGreaterThan(17 * HOUR_MS);
    expect(readyIn).toBeLessThan(18 * HOUR_MS);
  });

  it("reports the window that keeps the least", () => {
    const pace = assessPace({
      account: account([
        sessionWindow({
          utilization: 50,
          resetsIn: 2.5 * HOUR_MS
        }),
        ...midWeek(50)
      ]),
      now: NOW,
      isPaused: false,
      rateOf: window => (window.kind === UsageWindowKind.enum.session ? perHour(90) : perHour(4))
    });
    expect(pace?.kind).toBe(PacedWindowKind.enum.weekly);
    expect(pace?.continueAt).toBe(NOW + MID_WEEK_MS);
  });

  it("paces no one whose pace lasts to the reset", () => {
    expect(
      assess({
        windows: [
          sessionWindow({
            utilization: 95,
            resetsIn: 9 * MINUTE_MS
          })
        ],
        rate: perHour(20)
      })
    ).toBeNull();
  });

  it("never paces before a pace is known", () => {
    expect(
      assess({
        windows: midWeek(90),
        rate: null
      })
    ).toBeNull();
  });

  it("still paces an account whose usage credits would carry it past the limit", () => {
    expect(
      assessPace({
        account: {
          ...account(midWeek(50)),
          credits: CreditsState.enum.available
        },
        now: NOW,
        isPaused: false,
        rateOf: () => perHour(4)
      })
    ).not.toBeNull();
  });

  it("never paces when the account can't be read", () => {
    expect(
      assessPace({
        account: null,
        now: NOW,
        isPaused: false,
        rateOf: () => perHour(60)
      })
    ).toBeNull();
  });
});

describe("hasRoomToSpare", () => {
  function hasRoom(rate: number | null) {
    return hasRoomToSpare({
      account: account([
        weeklyWindow({
          utilization: 50,
          resetsIn: MID_WEEK_MS
        })
      ]),
      now: NOW,
      rateOf: () => rate
    });
  }

  it("vouches only for a pace well under what the window lets it keep", () => {
    expect(hasRoom(perHour(0.8))).toBe(true);
    expect(hasRoom(perHour(1))).toBe(false);
  });

  it("can't vouch before a pace is measured", () => {
    expect(hasRoom(null)).toBe(false);
  });
});

describe("paceForecasts", () => {
  it("forecasts each paced window by its own measure", () => {
    const forecasts = paceForecasts({
      account: account([
        sessionWindow({
          utilization: 70,
          resetsIn: 3 * HOUR_MS
        }),
        weeklyWindow({
          utilization: 30,
          resetsIn: 3 * DAY_MS
        })
      ]),
      now: NOW,
      rateOf: window => (window.kind === UsageWindowKind.enum.session ? perHour(30) : null),
      dailyRateOf: () => null
    });
    expect(forecasts.session?.runOutAt).toBe(NOW + HOUR_MS);
    expect(forecasts.session?.keep).toBeCloseTo(30 / 3 / 30, 4);
    expect(forecasts.session !== undefined && isForecastOverPace(forecasts.session)).toBe(true);
    // 30% in four days lasts another 9.3 days at that pace - past the reset.
    expect(forecasts.weekly?.runOutAt).toBeGreaterThan(NOW + 3 * DAY_MS);
    expect(forecasts.weekly?.keep).toBeNull();
  });

  it("has no run-out time before a session's burn is measured", () => {
    expect(
      paceForecasts({
        account: account([
          sessionWindow({
            utilization: 70,
            resetsIn: 3 * HOUR_MS
          })
        ]),
        now: NOW,
        rateOf: () => null,
        dailyRateOf: () => null
      }).session?.runOutAt
    ).toBeNull();
  });

  it("forecasts a weekly window at its last day's spend once it has one", () => {
    // 75% after four and a half days averages 0.69% an hour - out in 36 hours -
    // but the last day spent 0.41% an hour, which lasts the 61 hours left.
    const forecasts = paceForecasts({
      account: account([
        weeklyWindow({
          utilization: 75,
          resetsIn: 61 * HOUR_MS
        })
      ]),
      now: NOW,
      rateOf: () => null,
      dailyRateOf: () => perHour(0.41)
    });
    expect(forecasts.weekly?.runOutAt).toBeGreaterThan(NOW + 60 * HOUR_MS);
  });
});

describe("daily readings", () => {
  function reading({ hoursAgo, utilization }: { hoursAgo: number; utilization: number }) {
    return {
      at: NOW - hoursAgo * HOUR_MS,
      utilization,
      resetsAt: WEEKLY_RESET
    };
  }

  function readingsOver(hours: number) {
    let readings: UsageSample[] = [];
    for (let minutesAgo = hours * 60; minutesAgo >= 0; minutesAgo -= 1) {
      readings = withDailyReading({
        readings,
        reading: reading({
          hoursAgo: minutesAgo / 60,
          utilization: 50 + (hours * 60 - minutesAgo) / 60
        })
      });
    }

    return readings;
  }

  it("keeps about one reading an hour over the last day, the newest current", () => {
    const readings = readingsOver(30);
    expect(readings.length).toBeLessThanOrEqual(26);
    expect(readings.at(-1)?.at).toBe(NOW);
    expect(readings[0].at).toBeGreaterThan(NOW - DAY_MS);
  });

  it("measures the day's spend over wall time, nights included", () => {
    expect(dailyRate(readingsOver(30))).toBeCloseTo(perHour(1), 8);
  });

  it("needs six hours behind it", () => {
    expect(dailyRate(readingsOver(5))).toBeNull();
  });

  it("starts over in a new window", () => {
    const readings = withDailyReading({
      readings: readingsOver(10),
      reading: {
        ...reading({
          hoursAgo: 0,
          utilization: 1
        }),
        resetsAt: new Date(NOW + 7 * DAY_MS).toISOString()
      }
    });
    expect(readings).toHaveLength(1);
  });
});

describe("projectedRate", () => {
  it("counts a session that just started on a dear model at once", () => {
    expect(
      projectedRate({
        measured: perHour(1),
        ratePerLoad: perHour(0.05),
        load: 40
      })
    ).toBeCloseTo(perHour(2));
  });

  it("keeps the measured burn when it is the higher", () => {
    expect(
      projectedRate({
        measured: perHour(4),
        ratePerLoad: perHour(0.05),
        load: 40
      })
    ).toBeCloseTo(perHour(4));
  });

  it("keeps the load forecast when the readings measure the burn as none", () => {
    // A measured zero is any burn under a whole percent in two hours, so the
    // forecast may still run to three times that.
    expect(
      projectedRate({
        measured: 0,
        ratePerLoad: perHour(0.01),
        load: 40
      })
    ).toBeCloseTo(perHour(0.4));
    expect(
      projectedRate({
        measured: 0,
        ratePerLoad: perHour(10),
        load: 40
      })
    ).toBeCloseTo(perHour(1.5));
  });

  it("lifts the measured burn at most threefold, however far the load forecast runs", () => {
    expect(
      projectedRate({
        measured: perHour(1),
        ratePerLoad: perHour(10),
        load: 40
      })
    ).toBeCloseTo(perHour(3));
  });

  it("uses whichever is known, and nothing when neither is", () => {
    expect(
      projectedRate({
        measured: null,
        ratePerLoad: perHour(0.05),
        load: 40
      })
    ).toBeCloseTo(perHour(2));
    expect(
      projectedRate({
        measured: perHour(1),
        ratePerLoad: null,
        load: 40
      })
    ).toBeCloseTo(perHour(1));
    expect(
      projectedRate({
        measured: null,
        ratePerLoad: null,
        load: 40
      })
    ).toBeNull();
  });
});

describe("workRhythm", () => {
  it("works five minutes and rests what keeps the account to its keep share", () => {
    expect(workRhythm(0.5)).toEqual({
      stretch: 5 * MINUTE_MS,
      rest: 5 * MINUTE_MS
    });
    expect(workRhythm(0.25)).toEqual({
      stretch: 5 * MINUTE_MS,
      rest: 15 * MINUTE_MS
    });
  });

  it("does the same total work whatever the stretch: work over cycle length stays the keep share", () => {
    for (const keep of [0.12, 0.3, 0.6, 0.9]) {
      const { stretch, rest } = workRhythm(keep);
      expect(stretch / (stretch + rest)).toBeCloseTo(keep);
    }
  });

  it("rests two hours at most, so a slow keep share still measures the pace again", () => {
    expect(workRhythm(0.02)).toEqual({
      stretch: 5 * MINUTE_MS,
      rest: 120 * MINUTE_MS
    });
    expect(workRhythm(0).rest).toBe(120 * MINUTE_MS);
  });

  it("works longer, not rests less, when the keep share is high", () => {
    const { stretch, rest } = workRhythm(0.9);
    expect(rest).toBeCloseTo(2 * MINUTE_MS);
    expect(stretch).toBeCloseTo(18 * MINUTE_MS);
  });

  it("rests the minimum when the account keeps all its spend", () => {
    expect(workRhythm(1.4)).toEqual({
      stretch: 5 * MINUTE_MS,
      rest: 2 * MINUTE_MS
    });
  });
});

describe("slowRestUntil", () => {
  it.each([
    {
      isUserAway: false,
      minutes: 30
    },
    {
      isUserAway: true,
      minutes: 120
    }
  ])("rests $minutes minutes at most with the user away: $isUserAway", ({ isUserAway, minutes }) => {
    expect(
      slowRestUntil({
        keep: 0,
        readyAt: NOW + 12 * HOUR_MS,
        now: NOW,
        isUserAway
      })
    ).toBe(NOW + minutes * MINUTE_MS);
  });

  it("ends the rest where the rhythm says", () => {
    expect(
      slowRestUntil({
        keep: 0.5,
        readyAt: NOW + 12 * HOUR_MS,
        now: NOW
      })
    ).toBe(NOW + 5 * MINUTE_MS);
  });

  it("never rests past when the session would be back on pace anyway", () => {
    expect(
      slowRestUntil({
        keep: 0.5,
        readyAt: NOW + 3 * MINUTE_MS,
        now: NOW
      })
    ).toBe(NOW + 3 * MINUTE_MS);
  });
});

describe("pastTargetRate", () => {
  function rate({ utilization, daily = null }: { utilization: number; daily?: number | null }) {
    return pastTargetRate({
      window: {
        key: "seven_day",
        kind: UsageWindowKind.enum.weekly,
        label: "Weekly",
        utilization,
        budget: 95,
        resetsAt: new Date(NOW + HOUR_MS).toISOString()
      },
      daily,
      now: NOW
    });
  }

  it("judges a week past its target by its last day while nothing is measured", () => {
    expect(
      rate({
        utilization: 98,
        daily: 2 / HOUR_MS
      })
    ).toBe(2 / HOUR_MS);
  });

  it("falls back to the week's average without a day of readings", () => {
    expect(rate({ utilization: 98 })).toBeGreaterThan(0);
  });

  it("says nothing under the target", () => {
    expect(rate({ utilization: 90 })).toBeNull();
  });
});

describe("a user who is away", () => {
  // Two hours into a session window, spending far faster than it lasts.
  function judgeAway({ utilization, backInHours }: { utilization: number; backInHours: number | null }) {
    return assessPace({
      account: {
        plan: "max",
        source: "test",
        windows: [
          {
            key: "five_hour",
            kind: "session",
            label: "session",
            utilization,
            resetsAt: new Date(NOW + 3 * HOUR_MS).toISOString(),
            awayUntil: backInHours === null ? undefined : NOW + backInHours * HOUR_MS
          }
        ]
      },
      now: NOW,
      isPaused: false,
      rateOf: () => perHour(90)
    });
  }

  it.each([
    {
      utilization: 55,
      backInHours: null,
      isHeld: true
    },
    {
      utilization: 55,
      backInHours: 1,
      isHeld: false
    },
    {
      utilization: 65,
      backInHours: 1,
      isHeld: true
    },
    {
      utilization: 90,
      backInHours: 4,
      isHeld: false
    }
  ])("at $utilization% and back in $backInHours h is held: $isHeld", ({ utilization, backInHours, isHeld }) => {
    expect(
      judgeAway({
        utilization,
        backInHours
      }) !== null
    ).toBe(isHeld);
  });
});

describe("a quiet week judged by its day-long pace", () => {
  // Measured live: 12% of the week used with 4.2 days to go, a working burn of
  // 2.5% an hour while agents ran, and 4% spent over the whole last day.
  const window = weeklyWindow({
    utilization: 12,
    resetsIn: 100 * HOUR_MS
  });
  const working = perHour(2.5);
  const daily = perHour(4 / 24);

  it("slowed a session when the working burn stood in for the whole week ahead", () => {
    expect(
      assessPace({
        account: account([window]),
        now: NOW,
        isPaused: false,
        rateOf: () => working
      })
    ).not.toBeNull();
  });

  it("slows no one at the day-long pace the week really runs at", () => {
    const rate = dayLongPace({
      window,
      daily
    });
    expect(rate).toBe(daily);
    expect(
      assessPace({
        account: account([window]),
        now: NOW,
        isPaused: false,
        rateOf: () => rate
      })
    ).toBeNull();
  });

  it("leaves a session window to its working burn", () => {
    expect(
      dayLongPace({
        window: sessionWindow({
          utilization: 30,
          resetsIn: 2 * HOUR_MS
        }),
        daily
      })
    ).toBeNull();
  });
});
