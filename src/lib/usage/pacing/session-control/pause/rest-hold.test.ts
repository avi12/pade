import { describe, expect, it } from "vitest";

import {
  canHoldRest,
  heldRestUntil,
  pauseMethod,
  PauseMethod
} from "@/lib/usage/pacing/session-control/pause/rest-hold";

const HOLDING_KEYS = { canHoldToolCalls: true };
const STOPPING_KEYS = { canHoldToolCalls: false };

describe("canHoldRest", () => {
  it("holds whenever the agent's hook can", () => {
    expect(canHoldRest(HOLDING_KEYS)).toBe(true);
  });

  it("interrupts an agent with no hook that can hold", () => {
    expect(canHoldRest(STOPPING_KEYS)).toBe(false);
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

describe("pauseMethod", () => {
  function method({ isHeld = false, isIdle = false }) {
    return pauseMethod({
      isHeld,
      isIdle
    });
  }

  it("holds through the hook whenever it can", () => {
    expect(method({ isHeld: true })).toBe(PauseMethod.HOLD);
  });

  it("leaves an idle session alone and interrupts a running one", () => {
    expect(method({ isIdle: true })).toBe(PauseMethod.NONE);
    expect(method({})).toBe(PauseMethod.INTERRUPT);
  });
});
