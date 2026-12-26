import { describe, expect, it } from "vitest";

import { holdSaving } from "@/lib/usage/pacing/engine/steps/subagent-steps";
import { MEASURED_BURN_WINDOW_MS } from "@/lib/usage/pacing/session-control/load/burn-split";
import { demandFrom, loadAfterRest, totalDemand } from "@/lib/usage/pacing/session-control/load/demand";
import type { Demand, Rest } from "@/lib/usage/pacing/session-control/load/demand";

const NOW = Date.UTC(2026, 11, 4, 12);
const NO_HOLDS: ReadonlyMap<string, number> = new Map();

function demand({ own, subagent }: { own: number; subagent?: number }) {
  return {
    own,
    subagents:
      subagent === undefined
        ? []
        : [
            {
              id: "a1",
              description: null,
              load: subagent
            }
          ]
  } satisfies Demand;
}

function rest(share: number) {
  return {
    from: NOW - MEASURED_BURN_WINDOW_MS * share,
    until: null
  };
}

function from({
  measured,
  rests = [],
  holds = NO_HOLDS,
  remembered
}: {
  measured: Demand | null;
  rests?: Rest[];
  holds?: ReadonlyMap<string, number>;
  remembered?: Demand;
}) {
  return demandFrom({
    measured,
    rests,
    holds,
    remembered,
    now: NOW
  });
}

describe("demandFrom", () => {
  it("is the measured burn of a session nothing throttled", () => {
    expect(from({ measured: demand({ own: 10 }) })).toEqual(demand({ own: 10 }));
    expect(from({ measured: null })).toBeNull();
  });

  it("scales a rested session's burn to the time it was not resting", () => {
    const rested = from({
      measured: demand({
        own: 5,
        subagent: 5
      }),
      rests: [rest(0.5)]
    });
    expect(rested && totalDemand(rested)).toBe(20);
  });

  it("keeps the last demand while a rest leaves too little to read", () => {
    const remembered = demand({ own: 30 });
    expect(
      from({
        measured: demand({ own: 1 }),
        rests: [rest(0.9)],
        remembered
      })
    ).toEqual(remembered);
    expect(
      from({
        measured: null,
        rests: [rest(0.2)],
        remembered
      })
    ).toEqual(remembered);
  });

  it("counts a held subagent at what it spends unheld, never past what it spent before", () => {
    const holds = new Map([["a1", 20]]);
    const measured = demand({
      own: 0,
      subagent: 10
    });
    expect(
      from({
        measured,
        holds
      })?.subagents[0]?.load
    ).toBeCloseTo(10 / (1 - holdSaving(20)));
    expect(
      from({
        measured,
        holds,
        remembered: demand({
          own: 0,
          subagent: 12
        })
      })?.subagents[0]?.load
    ).toBe(12);
  });
});

const RESTED_AT_NOW = 10 * MEASURED_BURN_WINDOW_MS;

describe("loadAfterRest", () => {
  const demand: Demand = {
    own: 30,
    subagents: [
      {
        id: "helper",
        description: null,
        load: 10
      }
    ]
  };

  it("charges a session just continued from a rest its whole demand", () => {
    expect(
      loadAfterRest({
        load: 5,
        demand,
        rests: [
          {
            from: RESTED_AT_NOW - MEASURED_BURN_WINDOW_MS / 2,
            until: RESTED_AT_NOW - 1000
          }
        ],
        now: RESTED_AT_NOW
      })
    ).toBe(40);
  });

  it("keeps the measured load once the rest has left the window", () => {
    expect(
      loadAfterRest({
        load: 5,
        demand,
        rests: [
          {
            from: RESTED_AT_NOW - 3 * MEASURED_BURN_WINDOW_MS,
            until: RESTED_AT_NOW - 2 * MEASURED_BURN_WINDOW_MS
          }
        ],
        now: RESTED_AT_NOW
      })
    ).toBe(5);
  });

  it("never lowers a load already above the demand", () => {
    expect(
      loadAfterRest({
        load: 50,
        demand,
        rests: [
          {
            from: RESTED_AT_NOW - 1000,
            until: RESTED_AT_NOW - 500
          }
        ],
        now: RESTED_AT_NOW
      })
    ).toBe(50);
  });
});
