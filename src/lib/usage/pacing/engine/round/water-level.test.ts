import { describe, expect, it } from "vitest";

import { keepShares, waterLevel } from "@/lib/usage/pacing/engine/round/water-level";

describe("waterLevel", () => {
  it("fills every load to one level, leaving the ones under it whole", () => {
    // Loads 60, 30 and 10 with 60 to spend: allowed 25, 25 and 10.
    expect(
      waterLevel({
        loads: [60, 30, 10],
        budget: 60
      })
    ).toBe(25);
  });

  it("has no level while everything fits", () => {
    expect(
      waterLevel({
        loads: [60, 30, 10],
        budget: 100
      })
    ).toBeNull();
    expect(
      waterLevel({
        loads: [],
        budget: 0
      })
    ).toBeNull();
  });
});

describe("keepShares", () => {
  it("gives each session over the level its own share", () => {
    expect(
      keepShares({
        loads: [60, 30, 10],
        keep: 0.6
      })
    ).toEqual([25 / 60, 25 / 30, 1]);
  });

  it("cuts equal loads alike", () => {
    expect(
      keepShares({
        loads: [20, 20],
        keep: 0.5
      })
    ).toEqual([0.5, 0.5]);
  });

  it("keeps everything on an account that may keep it all", () => {
    expect(
      keepShares({
        loads: [3, 0, 7],
        keep: 1
      })
    ).toEqual([1, 1, 1]);
  });
});
