import { describe, expect, it } from "vitest";

import { UsageWindowKind } from "@/lib/types/usage";
import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { burnRate, projectedRate } from "@/lib/usage/pacing/engine/rate/burn-rate";
import { assessPace } from "@/lib/usage/pacing/engine/rate/usage-pace";
import { fitsToReset, samplesOfWeek } from "@/lib/usage/pacing/engine/rate/week-reset";
import { planRound } from "@/lib/usage/pacing/engine/round/account-round";
import { isOutOfRoom, slowRestUntil } from "@/lib/usage/pacing/engine/steps/work-rhythm";
import { weeklyBudget } from "@/lib/usage/pacing/target/weekly-target";

const NOW = Date.UTC(2026, 11, 4, 12);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RESET = new Date(NOW + HOUR_MS).toISOString();
const NEXT_RESET = new Date(NOW + 7 * 24 * HOUR_MS).toISOString();

function weekly({ utilization, resetsAt = RESET }: { utilization: number; resetsAt?: string }) {
  return {
    key: "seven_day",
    kind: UsageWindowKind.enum.weekly,
    label: "week",
    utilization,
    resetsAt
  } satisfies UsageWindow;
}

function judge({
  window,
  rate,
  budget = 90,
  isPaused = false
}: {
  window: UsageWindow;
  rate: number;
  budget?: number;
  isPaused?: boolean;
}) {
  return assessPace({
    account: {
      plan: "max",
      source: "test",
      windows: [
        {
          ...window,
          budget
        }
      ]
    } satisfies AccountUsage,
    now: NOW,
    isPaused,
    rateOf: () => rate
  });
}

/** A rise of one percent every `minutes`, read up to now. */
function readings(minutes: number) {
  return Array.from({ length: 31 }, (_, i) => ({
    at: NOW - (30 - i) * MINUTE_MS,
    utilization: 40 + Math.floor(i / minutes),
    resetsAt: RESET
  }));
}

describe("a window about to reset", () => {
  // One percent every ten minutes, an hour to go: 6% by the reset.
  const measured = burnRate(readings(10)) ?? 0;

  it("paces no one while the measured pace fits in what is left, half a reading step spare", () => {
    expect(
      judge({
        window: weekly({ utilization: 93 }),
        rate: measured
      })
    ).toBeNull();
    expect(
      judge({
        window: weekly({ utilization: 94 }),
        rate: measured
      })
    ).not.toBeNull();
  });

  it("still holds a week days out to its target, though it would end under the limit", () => {
    // 60% used with three days to go, on course to end at 95% of an 80% target.
    const window = weekly({
      utilization: 60,
      resetsAt: new Date(NOW + 72 * HOUR_MS).toISOString()
    });
    const rate = 35 / (72 * HOUR_MS);
    expect(
      judge({
        window,
        rate,
        budget: 80
      })?.keep
    ).toBeCloseTo(20 / 35);
  });

  it("lifts the measured pace by what several sessions and subagents run now", () => {
    const rate =
      projectedRate({
        measured,
        ratePerLoad: measured,
        load: 2.5
      }) ?? 0;
    // 15% by the reset, within the 20% of headroom an 80% target keeps.
    expect(
      judge({
        window: weekly({ utilization: 84 }),
        rate,
        budget: 80
      })
    ).toBeNull();
    expect(
      judge({
        window: weekly({ utilization: 85 }),
        rate,
        budget: 80
      })
    ).not.toBeNull();
  });

  it("releases the headroom once the pace takes longer than the time left to spend it", () => {
    // 10% of headroom lasts 100 minutes at the measured pace, 200 at half of it.
    for (const [rate, minutes] of [
      [measured, 100],
      [measured / 2, 200]
    ] as const) {
      const outside = weekly({
        utilization: 91,
        resetsAt: new Date(NOW + (minutes + 1) * MINUTE_MS).toISOString()
      });
      const inside = weekly({
        utilization: 91,
        resetsAt: new Date(NOW + minutes * MINUTE_MS).toISOString()
      });
      expect(
        judge({
          window: outside,
          rate
        })?.keep
      ).toBeLessThan(0.5);
      // Released: slowed only as much as lands on the limit at the reset.
      expect(
        judge({
          window: inside,
          rate
        })?.keep
      ).toBeCloseTo(8.5 / (rate * minutes * MINUTE_MS));
    }
  });

  it("is judged as usual while the pace is unmeasured", () => {
    expect(
      fitsToReset({
        window: weekly({ utilization: 10 }),
        rate: null,
        now: NOW
      })
    ).toBe(false);
  });
});

describe("a pace that costs only a short break before the reset", () => {
  function sessionWindow(minutesLeft: number) {
    return {
      key: "five_hour",
      kind: UsageWindowKind.enum.session,
      label: "session",
      utilization: 69.5,
      resetsAt: new Date(NOW + minutesLeft * MINUTE_MS).toISOString()
    } satisfies UsageWindow;
  }

  const rate = 30 / (2 * HOUR_MS);

  it.each([
    {
      minutesLeft: 150,
      isFitting: true
    },
    {
      minutesLeft: 151,
      isFitting: false
    }
  ])("with $minutesLeft minutes left fits: $isFitting", ({ minutesLeft, isFitting }) => {
    expect(
      fitsToReset({
        window: sessionWindow(minutesLeft),
        rate,
        now: NOW
      })
    ).toBe(isFitting);
  });
});

describe("three sessions at 99% with the week resetting in ten minutes", () => {
  const window = weekly({
    utilization: 99,
    resetsAt: new Date(NOW + 10 * MINUTE_MS).toISOString()
  });
  const slow = 0.25 / (10 * MINUTE_MS);
  const fast = 3 / (10 * MINUTE_MS);

  it("holds none of them, paused or working, at a pace that fits", () => {
    for (const isPaused of [false, true]) {
      expect(
        judge({
          window,
          rate: slow,
          isPaused
        })
      ).toBeNull();
    }
  });

  it("keeps them working at the pace that lands on the limit when it doesn't fit, never stopped", () => {
    const binding = judge({
      window,
      rate: fast
    });
    expect(binding?.keep).toBeCloseTo(0.5 / 3);
    expect(
      isOutOfRoom({
        window,
        rate: fast,
        now: NOW
      })
    ).toBe(false);
    const restUntil = slowRestUntil({
      keep: binding?.keep ?? 0,
      readyAt: binding?.readyAt ?? 0,
      now: NOW
    });
    // The rest ends in time to work what is left before the reset.
    expect(restUntil).toBeLessThan(NOW + 10 * MINUTE_MS);
    expect((NOW + 10 * MINUTE_MS - restUntil) * fast).toBeCloseTo(0.5);
  });

  it("rests to the last moment, never stops, at a pace past the headroom's horizon", () => {
    // 15% in ten minutes would spend more than the target's 10% of headroom.
    const rate = 15 / (10 * MINUTE_MS);
    const binding = judge({
      window,
      rate
    });
    expect(
      isOutOfRoom({
        window,
        rate,
        now: NOW
      })
    ).toBe(false);
    const restUntil = slowRestUntil({
      keep: binding?.keep ?? 0,
      readyAt: binding?.readyAt ?? 0,
      now: NOW
    });
    // What is left lasts the time after the rest at full pace.
    expect((NOW + 10 * MINUTE_MS - restUntil) * rate).toBeCloseTo(0.5);
  });

  it("steps, gates and blocks nothing while it fits, with or without subagents", () => {
    for (const subagentCount of [0, 3]) {
      const sessions = ["a", "b", "c"].map(id => ({
        id,
        name: id,
        accountKey: "avi@example.com",
        command: "claude",
        conversationId: id,
        reportedAt: NOW,
        load: 10,
        isResting: false,
        isUnpaced: true,
        overPace: null,
        canStepUp: false,
        hasRoom: false,
        subagents: Array.from({ length: subagentCount }, (_, i) => ({
          id: `agent-${i}`,
          description: null,
          load: 20
        }))
      }));
      const { plan, steps } = planRound({
        reports: [
          {
            label: "main",
            at: NOW,
            sessions
          }
        ],
        steps: {
          "a/agent-0": {
            step: "gate",
            holdSeconds: 45
          },
          "b/agent-1": {
            step: "wrapUp"
          }
        },
        steppedAt: new Map(),
        leader: "main",
        now: NOW
      });
      expect(plan.climb).toEqual([]);
      expect(steps).toEqual({});
      expect(plan.throttles.map(throttle => [throttle.isBlockingSpawns, throttle.subagents])).toEqual(
        sessions.map(() => [false, []])
      );
    }
  });
});

describe("just after the week rolled over", () => {
  const fresh = weekly({
    utilization: 1,
    resetsAt: NEXT_RESET
  });

  it("counts none of the old week's readings", () => {
    const samples = [
      ...readings(10),
      {
        at: NOW,
        utilization: 1,
        resetsAt: NEXT_RESET
      }
    ];
    const thisWeek = samplesOfWeek({
      samples,
      window: fresh
    });
    expect(thisWeek).toEqual([samples.at(-1)]);
    expect(burnRate(thisWeek)).toBeNull();
  });

  it("drops the budget the target held for the old week", () => {
    const target = {
      percentage: 60,
      chosenAt: NOW,
      decided: {
        "claude:seven_day": {
          heldReset: RESET,
          heldBudget: 95
        }
      }
    };
    expect(
      weeklyBudget({
        target,
        agent: "claude",
        window: fresh
      })
    ).toBe(60);
  });
});
