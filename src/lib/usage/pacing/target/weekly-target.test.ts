import { describe, expect, it } from "vitest";

import { assessPace } from "@/lib/usage/pacing/engine/rate/usage-pace";
import { decideWeeklyTarget, withWeeklyBudgets } from "@/lib/usage/pacing/target/weekly-target";
import type { WeeklyTarget } from "@/lib/usage/pacing/target/weekly-target";

const DAY_MS = 24 * 60 * 60_000;
const CHOSEN_AT = Date.parse("2026-12-04T12:00:00Z");
const THIS_RESET = new Date(CHOSEN_AT + 3 * DAY_MS).toISOString();
const NEXT_RESET = new Date(CHOSEN_AT + 10 * DAY_MS).toISOString();

function target(percentage: number) {
  return {
    percentage,
    chosenAt: CHOSEN_AT,
    decided: {}
  } satisfies WeeklyTarget;
}

function account({ utilization, resetsAt }: { utilization: number; resetsAt: string }) {
  return {
    plan: "max",
    source: "test",
    windows: [
      {
        key: "seven_day",
        kind: "weekly" as const,
        label: "Weekly",
        utilization,
        resetsAt
      }
    ]
  };
}

function budgetAfter({
  percentage,
  utilization,
  resetsAt = THIS_RESET,
  laterReset = resetsAt
}: {
  percentage: number;
  utilization: number;
  resetsAt?: string;
  laterReset?: string;
}) {
  const decided = decideWeeklyTarget({
    target: target(percentage),
    agent: "claude",
    account: account({
      utilization,
      resetsAt
    })
  });
  const [window] = withWeeklyBudgets({
    target: decided,
    agent: "claude",
    account: account({
      utilization,
      resetsAt: laterReset
    })
  }).windows;
  return "budget" in window ? window.budget : undefined;
}

describe("weekly target", () => {
  it("applies at once while usage has not passed it", () => {
    expect(
      budgetAfter({
        percentage: 80,
        utilization: 80
      })
    ).toBe(80);
  });

  it("keeps the smallest headroom for a week already past it", () => {
    expect(
      budgetAfter({
        percentage: 80,
        utilization: 87
      })
    ).toBe(95);
  });

  it("rations what is left of a week past the smallest headroom", () => {
    expect(
      budgetAfter({
        percentage: 80,
        utilization: 97
      })
    ).toBe(100);
  });

  it("takes over at the next weekly reset", () => {
    expect(
      budgetAfter({
        percentage: 80,
        utilization: 87,
        laterReset: NEXT_RESET
      })
    ).toBe(80);
  });

  it("never waits out a week that began after the choice", () => {
    expect(
      budgetAfter({
        percentage: 80,
        utilization: 87,
        resetsAt: NEXT_RESET
      })
    ).toBe(80);
  });
});

describe("pacing under a weekly budget", () => {
  // A day before the reset, burning two percent an hour: 48% by the reset, more
  // than the headroom of either target, so neither is released.
  const now = Date.parse(THIS_RESET) - DAY_MS;
  const hourlyRate = 2 / (60 * 60_000);

  function bindingFor({ utilization, budget }: { utilization: number; budget: number }) {
    const [window] = account({
      utilization,
      resetsAt: THIS_RESET
    }).windows;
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
      },
      now,
      isPaused: false,
      rateOf: () => hourlyRate
    });
  }

  it("slows sooner under a lower target", () => {
    expect(
      bindingFor({
        utilization: 60,
        budget: 95
      })
    ).toBeNull();
    expect(
      bindingFor({
        utilization: 60,
        budget: 65
      })
    ).not.toBeNull();
  });

  it("rations the last percents with no burst allowance", () => {
    // 3% left over a day affords an eighth of a percent an hour, a sixteenth of
    // the two it burns.
    const binding = bindingFor({
      utilization: 97,
      budget: 100
    });

    expect(binding?.keep).toBeCloseTo(3 / 24 / 2, 2);
  });
});
