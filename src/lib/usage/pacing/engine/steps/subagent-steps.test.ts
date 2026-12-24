import { describe, expect, it } from "vitest";

import { SubagentStepKind } from "@/lib/types/pacing";
import {
  easedSubagentStep,
  holdForSaving,
  holdSaving,
  isBlockingSpawns,
  MAXIMUM_HOLD_SECONDS,
  MINIMUM_HOLD_SECONDS,
  NO_SPAWN_SHED,
  subagentStepFor
} from "@/lib/usage/pacing/engine/steps/subagent-steps";

const WRAP_UP = {
  step: SubagentStepKind.enum.wrapUp
} as const;

function gate(holdSeconds: number) {
  return {
    step: SubagentStepKind.enum.gate,
    holdSeconds
  } as const;
}

describe("the gate length", () => {
  it("saves the share it was sized for", () => {
    expect(holdSaving(holdForSaving(0.5))).toBeCloseTo(0.5, 1);
    expect(holdSaving(holdForSaving(0.6))).toBeCloseTo(0.6, 1);
  });

  it("grows with the shed and stays within its bounds", () => {
    expect(holdForSaving(0.2)).toBeLessThan(holdForSaving(0.5));
    expect(holdForSaving(0)).toBe(MINIMUM_HOLD_SECONDS);
    expect(holdForSaving(0.99)).toBe(MAXIMUM_HOLD_SECONDS);
    expect(holdForSaving(1)).toBe(MAXIMUM_HOLD_SECONDS);
  });
});

describe("subagentStepFor", () => {
  it("gates sized to the shed, and the shortest hold while the shed is unknown", () => {
    expect(
      subagentStepFor({
        current: undefined,
        shed: 0.5
      })
    ).toEqual(gate(holdForSaving(0.5)));
    expect(
      subagentStepFor({
        current: undefined,
        shed: null
      })
    ).toEqual(gate(MINIMUM_HOLD_SECONDS));
  });

  it("follows the share up and down, and lifts the hold at or under the level", () => {
    for (const shed of [0.2, 0.6]) {
      expect(
        subagentStepFor({
          current: gate(10),
          shed
        })
      ).toEqual(gate(holdForSaving(shed)));
    }

    expect(
      subagentStepFor({
        current: gate(10),
        shed: 0
      })
    ).toBeUndefined();
  });

  it("wraps up only when the longest hold still isn't enough", () => {
    const current = gate(MAXIMUM_HOLD_SECONDS);
    expect(
      subagentStepFor({
        current,
        shed: 0.9
      })
    ).toEqual(WRAP_UP);
    expect(
      subagentStepFor({
        current,
        shed: 0.6
      })
    ).toEqual(gate(holdForSaving(0.6)));
    expect(
      subagentStepFor({
        current: WRAP_UP,
        shed: 0
      })
    ).toEqual(WRAP_UP);
  });
});

describe("easedSubagentStep", () => {
  it("halves a hold and lifts it under the shortest", () => {
    expect(easedSubagentStep(gate(40))).toEqual(gate(20));
    expect(easedSubagentStep(gate(MINIMUM_HOLD_SECONDS))).toBeNull();
  });

  it("lets a subagent told to wrap up finish", () => {
    expect(easedSubagentStep(WRAP_UP)).toEqual(WRAP_UP);
  });
});

describe("isBlockingSpawns", () => {
  it("blocks new subagents only past the threshold, never on an unknown shed", () => {
    expect(isBlockingSpawns(NO_SPAWN_SHED)).toBe(true);
    expect(isBlockingSpawns(NO_SPAWN_SHED - 0.01)).toBe(false);
    expect(isBlockingSpawns(null)).toBe(false);
  });
});
