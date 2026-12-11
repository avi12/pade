import { describe, expect, it } from "vitest";

import {
  isPacingLeading,
  narrowRequest,
  nextPressure,
  NO_PRESSURE,
  shedShare,
  subagentLimits,
  subagentsToNarrow,
  SUSTAINED_SAMPLES
} from "@/lib/system/headroom/headroom-policy";
import type { Pressure } from "@/lib/system/headroom/headroom-policy";

function afterReadings({ readings, headroom }: { readings: (number | null)[]; headroom: number | null }) {
  let pressure: Pressure = NO_PRESSURE;
  for (const freePercent of readings) {
    pressure = nextPressure({
      previous: pressure,
      freePercent,
      headroom
    });
  }

  return pressure;
}

describe("nextPressure", () => {
  it("is not short with no headroom set", () => {
    expect(
      afterReadings({
        readings: [1, 1, 1, 1],
        headroom: null
      }).isShort
    ).toBe(false);
  });

  it("is not short before the first reading", () => {
    expect(
      afterReadings({
        readings: [null, null, null, null],
        headroom: 20
      }).isShort
    ).toBe(false);
  });

  it("ignores a spike shorter than the sustained run", () => {
    const spike = Array.from({ length: SUSTAINED_SAMPLES - 1 }, () => 5);

    expect(
      afterReadings({
        readings: [...spike, 50],
        headroom: 20
      }).isShort
    ).toBe(false);
  });

  it("turns short once the shortage is sustained", () => {
    expect(
      afterReadings({
        readings: Array.from({ length: SUSTAINED_SAMPLES }, () => 10),
        headroom: 20
      }).isShort
    ).toBe(true);
  });

  it("stays short just past the headroom and recovers only well past it", () => {
    const short = Array.from({ length: SUSTAINED_SAMPLES }, () => 10);
    const barelyBack = Array.from({ length: SUSTAINED_SAMPLES }, () => 22);
    const wellBack = Array.from({ length: SUSTAINED_SAMPLES }, () => 30);

    expect(
      afterReadings({
        readings: [...short, ...barelyBack],
        headroom: 20
      }).isShort
    ).toBe(true);
    expect(
      afterReadings({
        readings: [...short, ...wellBack],
        headroom: 20
      }).isShort
    ).toBe(false);
  });
});

describe("shedShare", () => {
  it("asks little for a small dip and never everything for a deep one", () => {
    expect(
      shedShare({
        freePercent: 19,
        headroom: 20
      })
    ).toBe(0.25);
    expect(
      shedShare({
        freePercent: 0,
        headroom: 20
      })
    ).toBe(0.75);
    expect(
      shedShare({
        freePercent: 10,
        headroom: 20
      })
    ).toBe(0.5);
  });
});

describe("subagentLimits", () => {
  it("narrows the session running the most, in proportion", () => {
    const limits = subagentLimits({
      sessions: [
        {
          id: "wide",
          subagents: 8
        },
        {
          id: "narrow",
          subagents: 2
        }
      ],
      shed: 0.5
    });

    expect(limits.get("wide")).toBe(4);
    expect(limits.get("narrow")).toBe(1);
  });

  it("leaves a session already at its share alone", () => {
    const limits = subagentLimits({
      sessions: [
        {
          id: "one",
          subagents: 1
        }
      ],
      shed: 0.75
    });

    expect(limits.size).toBe(0);
  });

  it("never asks for fewer than one", () => {
    const limits = subagentLimits({
      sessions: [
        {
          id: "many",
          subagents: 3
        }
      ],
      shed: 0.75
    });

    expect(limits.get("many")).toBe(1);
  });
});

describe("narrowRequest", () => {
  it("names the resource, what is free and the limit", () => {
    expect(
      narrowRequest({
        resource: "memory",
        freePercent: 6.4,
        limit: 2
      })
    ).toBe(
      "PADE: this computer is short on memory (6% free). Keep working, but run at most 2 subagents at once: let the ones running finish before starting more"
    );
  });

  it("speaks of one subagent in the singular", () => {
    expect(
      narrowRequest({
        resource: "cpu",
        freePercent: 3,
        limit: 1
      })
    ).toContain("at most 1 subagent at once");
  });
});

const FREE_HOLD = {
  isStopped: false,
  isBlockingSpawns: false,
  wrappingUp: 0
};

describe("coordination with usage pacing", () => {
  it("leaves a stopped session and one barred from spawning to pacing", () => {
    expect(
      isPacingLeading({
        ...FREE_HOLD,
        isStopped: true
      })
    ).toBe(true);
    expect(
      isPacingLeading({
        ...FREE_HOLD,
        isBlockingSpawns: true
      })
    ).toBe(true);
    expect(isPacingLeading(FREE_HOLD)).toBe(false);
  });

  it("does not count the lead agent or the subagents pacing is winding down", () => {
    expect(
      subagentsToNarrow({
        listed: 7,
        hold: {
          ...FREE_HOLD,
          wrappingUp: 4
        }
      })
    ).toBe(2);
    expect(
      subagentsToNarrow({
        listed: 2,
        hold: {
          ...FREE_HOLD,
          wrappingUp: 3
        }
      })
    ).toBe(0);
  });
});
