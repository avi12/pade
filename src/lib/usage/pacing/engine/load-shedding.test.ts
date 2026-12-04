import { describe, expect, it } from "vitest";

import {
  costWeight,
  coversShed,
  hasCoveringStep,
  isBetweenRests,
  lightestToRestore,
  measuredPerEstimated,
  sessionLoad,
  shedFraction
} from "@/lib/usage/pacing/engine/load-shedding";
import { workRhythm } from "@/lib/usage/pacing/engine/usage-pace";

describe("costWeight", () => {
  it("prices a dearer tier above a cheaper one at the same effort", () => {
    const opus = costWeight({
      model: "claude-opus-5-5",
      effort: "high"
    });
    const sonnet = costWeight({
      model: "claude-sonnet-5-5",
      effort: "high"
    });
    const haiku = costWeight({
      model: "claude-haiku-5-5",
      effort: "high"
    });
    expect(opus).toBeGreaterThan(sonnet);
    expect(sonnet).toBeGreaterThan(haiku);
  });

  it("prices the tiers by their long-context list-price ratio", () => {
    const haiku = costWeight({
      model: "claude-haiku-5-5"
    });
    expect(
      costWeight({
        model: "claude-sonnet-5-5"
      }) / haiku
    ).toBe(4);
    expect(
      costWeight({
        model: "claude-opus-5-5"
      }) / haiku
    ).toBe(8);
    expect(
      costWeight({
        model: "claude-fable-5-1"
      }) / haiku
    ).toBe(20);
  });

  it("prices more effort above less on the same model", () => {
    const high = costWeight({
      model: "claude-opus-5-5",
      effort: "max"
    });
    const low = costWeight({
      model: "claude-opus-5-5",
      effort: "low"
    });
    expect(high).toBeGreaterThan(low);
  });

  it("puts an unknown model and effort at the middle", () => {
    expect(
      costWeight({
        model: "mystery-model"
      })
    ).toBe(
      costWeight({
        model: "claude-sonnet-5-5"
      })
    );
  });
});

describe("measuredPerEstimated", () => {
  it("scales an estimate onto what the measured sessions burn", () => {
    expect(
      measuredPerEstimated([
        {
          measured: 3000,
          estimated: 2
        },
        {
          measured: 1000,
          estimated: 2
        }
      ])
    ).toBe(1000);
  });

  it("leaves an estimate as it is while nothing is measured", () => {
    expect(measuredPerEstimated([])).toBe(1);
    expect(
      measuredPerEstimated([
        {
          measured: 500,
          estimated: 0
        }
      ])
    ).toBe(1);
  });
});

describe("sessionLoad", () => {
  it("grows with each subagent the session runs", () => {
    const alone = sessionLoad({
      cost: 5,
      workingShare: 1,
      subagents: 0
    });
    const withThree = sessionLoad({
      cost: 5,
      workingShare: 1,
      subagents: 3
    });
    expect(withThree).toBe(alone * 4);
  });

  it("weighs a session by how much of the time it works", () => {
    expect(
      sessionLoad({
        cost: 4,
        workingShare: 0.25,
        subagents: 0
      })
    ).toBe(1);
  });
});

describe("coversShed", () => {
  it("takes an effort or model step only when it saves the whole shed on its own", () => {
    expect(
      coversShed({
        saving: 0.3,
        shed: 0.2
      })
    ).toBe(true);
    expect(
      coversShed({
        saving: 0.3,
        shed: 0.8
      })
    ).toBe(false);
  });

  it("lets any saving step go first while the shed is unknown, never a step that saves nothing", () => {
    expect(
      coversShed({
        saving: 0.1,
        shed: null
      })
    ).toBe(true);
    expect(
      coversShed({
        saving: 0,
        shed: null
      })
    ).toBe(false);
  });
});

describe("shedFraction", () => {
  it("asks for the share of the spend the window doesn't let the account keep", () => {
    expect(shedFraction(0.25)).toBeCloseTo(0.75);
  });

  it("asks for everything at most, and nothing on pace", () => {
    expect(shedFraction(-0.5)).toBe(1);
    expect(shedFraction(1)).toBeNull();
    expect(shedFraction(1.7)).toBeNull();
  });
});

describe("hasCoveringStep", () => {
  it("takes either step that covers the shed, else leaves it to a rest", () => {
    const savings = {
      effortSaving: 0.2,
      modelSaving: 0.5
    };
    expect(
      hasCoveringStep({
        ...savings,
        shed: 0.5
      })
    ).toBe(true);
    expect(
      hasCoveringStep({
        ...savings,
        shed: 0.6
      })
    ).toBe(false);
  });
});

describe("isBetweenRests", () => {
  it("makes a session work its rhythm's stretch after a rest, never before its first", () => {
    const now = Date.UTC(2026, 11, 4);
    const half = {
      keep: 0.5,
      now
    };
    expect(
      isBetweenRests({
        ...half,
        restEndedAt: now - 60_000
      })
    ).toBe(true);
    expect(
      isBetweenRests({
        ...half,
        restEndedAt: now - workRhythm(half.keep).stretch
      })
    ).toBe(false);
    expect(
      isBetweenRests({
        ...half,
        restEndedAt: null
      })
    ).toBe(false);
  });
});

describe("lightestToRestore", () => {
  it("steps the lightest session back up first", () => {
    expect(
      lightestToRestore([
        {
          id: "heavy",
          load: 9
        },
        {
          id: "light",
          load: 2
        }
      ])
    ).toBe("light");
  });

  it("has nothing to restore when no session is stepped down", () => {
    expect(lightestToRestore([])).toBeNull();
  });
});
