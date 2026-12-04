import { describe, expect, it } from "vitest";

import { canHoldRest, heldRestUntil } from "@/lib/usage/pacing/session-control/rest-hold";

const HOLDING_KEYS = { canHoldToolCalls: true };
const STOPPING_KEYS = { canHoldToolCalls: false };

describe("canHoldRest", () => {
  it("holds whenever the agent's hook can", () => {
    expect(canHoldRest(HOLDING_KEYS)).toBe(true);
  });

  it("stops an agent with no hook that can hold", () => {
    expect(canHoldRest(STOPPING_KEYS)).toBe(false);
    expect(canHoldRest(null)).toBe(false);
  });
});

describe("heldRestUntil", () => {
  it("is a held rest's end", () => {
    expect(
      heldRestUntil({
        isHeld: true,
        restUntil: 5000,
        continueAt: 9000
      })
    ).toBe(5000);
  });

  it("is a held stop's continue time", () => {
    expect(
      heldRestUntil({
        isHeld: true,
        restUntil: null,
        continueAt: 9000
      })
    ).toBe(9000);
  });

  it("is nothing for a pause that isn't held", () => {
    expect(
      heldRestUntil({
        isHeld: false,
        restUntil: 5000,
        continueAt: 9000
      })
    ).toBeNull();
    expect(heldRestUntil(undefined)).toBeNull();
  });
});
