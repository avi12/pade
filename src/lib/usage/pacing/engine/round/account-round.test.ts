import { describe, expect, it } from "vitest";

import { SubagentStepKind } from "@/lib/types/pacing";
import { planRound } from "@/lib/usage/pacing/engine/round/account-round";
import { PacingMessageKind, parsePacingMessage } from "@/lib/usage/pacing/engine/round/account-round-messages";
import type {
  SessionReport,
  SubagentSteps,
  WindowReport
} from "@/lib/usage/pacing/engine/round/account-round-messages";
import { freshReports, roundLeader } from "@/lib/usage/pacing/engine/round/leader";
import { subagentKey } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import { controlThrottle, isThrottling } from "@/lib/usage/pacing/engine/round/throttle";
import { holdForSaving, NO_SPAWN_SHED } from "@/lib/usage/pacing/engine/steps/subagent-steps";

const NOW = Date.UTC(2026, 10, 7, 12);
const ACCOUNT = "avi@example.com";
const NO_STEPS: SubagentSteps = {};
const NEVER_STEPPED: ReadonlyMap<string, number> = new Map();

function session(overrides: Partial<SessionReport> & Pick<SessionReport, "id">) {
  return {
    name: overrides.id,
    accountKey: ACCOUNT,
    command: "claude",
    conversationId: `${overrides.id}-conversation`,
    reportedAt: NOW,
    load: 10,
    isResting: false,
    isUnpaced: false,
    overPace: null,
    canStepUp: false,
    hasRoom: false,
    subagents: [],
    ...overrides
  };
}

/** Over pace by `shed`, with a model step saving `modelSaving` of its load. */
function over({ shed, modelSaving = 0 }: { shed: number | null; modelSaving?: number }) {
  return {
    shed,
    effortSaving: 0,
    modelSaving,
    restEndedAt: null,
    isShortOfStretch: false
  };
}

function subagent({ id, load }: { id: string; load: number }) {
  return {
    id,
    description: null,
    load
  };
}

function gate(holdSeconds: number) {
  return {
    step: SubagentStepKind.enum.gate,
    holdSeconds
  } as const;
}

function windowReport({ label, sessions }: { label: string; sessions: SessionReport[] }) {
  return {
    label,
    at: NOW,
    sessions
  };
}

function oneWindow(sessions: SessionReport[]) {
  return [
    windowReport({
      label: "main",
      sessions
    })
  ];
}

function round({
  reports,
  steps = NO_STEPS,
  steppedAt = NEVER_STEPPED
}: {
  reports: WindowReport[];
  steps?: SubagentSteps;
  steppedAt?: ReadonlyMap<string, number>;
}) {
  return planRound({
    reports,
    steps,
    steppedAt,
    leader: "main",
    now: NOW
  });
}

describe("the round's leader", () => {
  it("is one window, the same whichever window asks", () => {
    const reports = ["window-2", "main", "window-1"].map(label =>
      windowReport({
        label,
        sessions: []
      })
    );
    expect(roundLeader(reports)).toBe("main");
    expect(roundLeader(reports.toReversed())).toBe("main");
    expect(roundLeader([])).toBeNull();
  });

  it("drops a window that stopped reporting, so the next one leads", () => {
    const reports = [
      {
        ...windowReport({
          label: "main",
          sessions: []
        }),
        at: NOW - 10 * 60_000
      },
      windowReport({
        label: "window-1",
        sessions: []
      })
    ];
    const fresh = freshReports({
      reports,
      now: NOW,
      lifetimeMs: 150_000
    });
    expect(roundLeader(fresh)).toBe("window-1");
  });
});

describe("planRound shares an over-pace account evenly", () => {
  // Loads 60 (its three subagents included), 30 and 10; the account keeps 60%.
  const heavy = session({
    id: "heavy",
    load: 30,
    overPace: over({
      shed: 0.4,
      modelSaving: 0.7
    }),
    subagents: ["a1", "a2", "a3"].map(id =>
      subagent({
        id,
        load: 10
      })
    )
  });
  const middle = session({
    id: "middle",
    load: 30,
    overPace: over({ shed: 0.4 })
  });
  const light = session({
    id: "light",
    load: 10,
    overPace: over({ shed: 0.4 })
  });
  const { plan, steps } = round({
    reports: [
      windowReport({
        label: "main",
        sessions: [light]
      }),
      windowReport({
        label: "window-1",
        sessions: [heavy, middle]
      })
    ]
  });

  it("slows each session over the level by its own share, whatever window holds it", () => {
    expect(plan.climb).toEqual([
      {
        sessionId: "heavy",
        keep: 25 / 60
      },
      {
        sessionId: "middle",
        keep: 25 / 30
      }
    ]);
    expect(plan.steppedAccounts).toEqual([ACCOUNT]);
  });

  it("holds the subagents of a session stepping its choice to that session's share", () => {
    expect(Object.values(steps)).toEqual(Array.from({ length: 3 }, () => gate(holdForSaving(1 - 25 / 60))));
  });

  it("blocks spawns only where the session's own shed passes the threshold", () => {
    const blocked = plan.throttles.filter(throttle => throttle.isBlockingSpawns).map(throttle => throttle.sessionId);
    expect(1 - 25 / 60).toBeGreaterThan(NO_SPAWN_SHED);
    expect(blocked).toEqual(["heavy"]);
  });

  it("asks nothing of a session under the level, lifting what was held", () => {
    const under = session({
      id: "under",
      load: 1,
      overPace: over({ shed: 0.4 }),
      subagents: [
        subagent({
          id: "a1",
          load: 1
        })
      ]
    });
    const result = round({
      reports: oneWindow([under, middle]),
      steps: {
        "under/a1": gate(20)
      }
    });
    expect(result.plan.climb.map(entry => entry.sessionId)).toEqual(["middle"]);
    expect(result.steps).toEqual({});
  });

  it("leaves a resting session's subagents to its rest", () => {
    const resting = session({
      id: "resting",
      load: 1,
      overPace: over({ shed: 0.4 }),
      subagents: [
        subagent({
          id: "a1",
          load: 50
        })
      ]
    });
    const result = round({ reports: oneWindow([resting]) });
    expect(result.plan.climb).toHaveLength(1);
    expect(result.steps).toEqual({});
  });

  it("counts a resting session's demand toward the level and asks nothing more of it", () => {
    const result = round({
      reports: oneWindow([
        session({
          id: "resting",
          load: 60,
          isResting: true
        }),
        session({
          id: "working",
          load: 20,
          overPace: over({ shed: 0.5 })
        })
      ])
    });
    // 80 demanded, 40 to spend: the level is 20, so the working one is untouched.
    expect(result.plan.climb).toEqual([]);
  });

  it("does not rest a session still working its stretch since its last rest", () => {
    const result = round({
      reports: oneWindow([
        session({
          id: "s",
          overPace: {
            ...over({ shed: 0.5 }),
            restEndedAt: NOW - 60_000
          }
        })
      ])
    });
    expect(result.plan.climb).toEqual([]);
    expect(result.plan.steppedAccounts).toEqual([]);
  });

  it("nudges only the largest load while the shed is unknown", () => {
    const result = round({
      reports: oneWindow([
        session({
          id: "small",
          overPace: over({ shed: null })
        }),
        session({
          id: "large",
          load: 40,
          overPace: over({ shed: null })
        })
      ])
    });
    expect(result.plan.climb).toEqual([
      {
        sessionId: "large",
        keep: null
      }
    ]);
  });

  it("keeps other accounts out of the round", () => {
    const result = round({
      reports: oneWindow([
        session({
          id: "over",
          overPace: over({ shed: 0.5 })
        }),
        session({
          id: "other",
          accountKey: "someone@example.com",
          load: 90
        })
      ])
    });
    expect(result.plan.climb.map(entry => entry.sessionId)).toEqual(["over"]);
    expect(result.plan.throttles.find(entry => entry.sessionId === "other")?.isBlockingSpawns).toBe(false);
  });

  it("does not step a session again on a report older than its last step", () => {
    const result = round({
      reports: oneWindow([
        session({
          id: "s",
          reportedAt: NOW - 30_000,
          overPace: over({ shed: 0.5 })
        })
      ]),
      steppedAt: new Map([["s", NOW - 10_000]])
    });
    expect(result.plan.climb).toEqual([]);
  });
});

describe("planRound with room again", () => {
  const key = subagentKey({
    sessionId: "a",
    subagentId: "a1"
  });
  const held: SubagentSteps = { [key]: gate(20) };
  const roomy = session({
    id: "a",
    hasRoom: true,
    subagents: [
      subagent({
        id: "a1",
        load: 5
      })
    ]
  });

  it("eases holds and restores the lightest stepped-down session", () => {
    const { plan, steps } = round({
      reports: [
        windowReport({
          label: "main",
          sessions: [roomy]
        }),
        windowReport({
          label: "window-1",
          sessions: [
            session({
              id: "light",
              load: 2,
              hasRoom: true,
              canStepUp: true
            }),
            session({
              id: "heavy",
              load: 20,
              hasRoom: true,
              canStepUp: true
            })
          ]
        })
      ],
      steps: {
        ...held,
        "a/finished": {
          step: SubagentStepKind.enum.wrapUp
        }
      }
    });
    expect(steps).toEqual({ [key]: gate(10) });
    expect(plan.restore).toEqual(["light"]);
  });

  it("holds the steps while some session on the account has no room yet", () => {
    const { steps } = round({
      reports: oneWindow([roomy, session({ id: "b" })]),
      steps: held
    });
    expect(steps).toEqual(held);
  });
});

describe("the wire between windows", () => {
  it("accepts a well-formed plan and refuses a malformed one", () => {
    const { plan } = round({ reports: oneWindow([session({ id: "s" })]) });
    expect(
      parsePacingMessage({
        kind: PacingMessageKind.enum.plan,
        plan
      }).success
    ).toBe(true);
    expect(
      parsePacingMessage({
        kind: PacingMessageKind.enum.plan,
        plan: {
          leader: 1
        }
      }).success
    ).toBe(false);
  });

  it("writes a throttle as the control file holds it", () => {
    const throttle = {
      isBlockingSpawns: false,
      subagents: [
        {
          id: "a1",
          description: null,
          step: {
            step: SubagentStepKind.enum.wrapUp
          }
        }
      ]
    };
    expect(isThrottling(throttle)).toBe(true);
    expect(controlThrottle(throttle)).toEqual({
      isBlockingSpawns: false,
      subagents: {
        a1: {
          step: SubagentStepKind.enum.wrapUp
        }
      }
    });
    expect(
      isThrottling({
        isBlockingSpawns: false,
        subagents: []
      })
    ).toBe(false);
  });
});

describe("sessions the user continued", () => {
  const behind = over({ shed: 0.4 });

  function exempt({ id, load = 10 }: { id: string; load?: number }) {
    return session({
      id,
      load,
      isExempt: true
    });
  }

  function judged(id: string) {
    return session({
      id,
      overPace: behind
    });
  }

  function climbs(sessions: SessionReport[]) {
    return round({ reports: oneWindow(sessions) }).plan.climb;
  }

  it("takes one continued session's spend off before the others share", () => {
    // Of 30 in load the account may spend 18: 10 goes to the continued one.
    expect(climbs([exempt({ id: "a" }), judged("b"), judged("c")])).toEqual([
      {
        sessionId: "b",
        keep: expect.closeTo(0.4)
      },
      {
        sessionId: "c",
        keep: expect.closeTo(0.4)
      }
    ]);
  });

  it("rests the others at once when nothing remains, in a work stretch or not", () => {
    const justRested = session({
      id: "b",
      overPace: {
        ...behind,
        restEndedAt: NOW
      }
    });
    expect(
      climbs([
        exempt({
          id: "a",
          load: 30
        }),
        justRested
      ])
    ).toEqual([
      {
        sessionId: "b",
        keep: 0,
        isCrowdedOut: true
      }
    ]);
  });

  it("asks nothing when every session was continued", () => {
    const { plan } = round({ reports: oneWindow([exempt({ id: "a" }), exempt({ id: "b" })]) });
    expect(plan.climb).toEqual([]);
    expect(plan.throttles.every(throttle => !throttle.isBlockingSpawns)).toBe(true);
  });

  it("levels a session with the others again once its run ends, one of them left running", () => {
    expect(climbs([judged("a"), judged("b")]).map(climb => climb.keep)).toEqual([expect.closeTo(0.6)]);
  });

  it("charges only the account the continued session bills", () => {
    const other = session({
      id: "codex",
      accountKey: "other@example.com",
      command: "codex",
      overPace: behind
    });
    const plan = climbs([
      exempt({
        id: "a",
        load: 30
      }),
      judged("b"),
      other
    ]);
    expect(plan.find(climb => climb.sessionId === "codex")).toEqual({
      sessionId: "codex",
      keep: expect.closeTo(0.6)
    });
  });
});

describe("planRound keeps one session running", () => {
  function atFloor({ id, load, shed }: { id: string; load: number; shed: number }) {
    return session({
      id,
      load,
      overPace: over({ shed })
    });
  }

  function climbing(sessions: SessionReport[]) {
    return round({ reports: oneWindow(sessions) }).plan.climb.map(climb => climb.sessionId);
  }

  it("rests all but the lightest when every session is due a rest and one fits the budget", () => {
    // 40 demanded, 20 to spend: the lightest (10) fits, so it keeps working.
    expect(
      climbing([
        atFloor({
          id: "light",
          load: 10,
          shed: 0.5
        }),
        atFloor({
          id: "heavy",
          load: 30,
          shed: 0.5
        })
      ])
    ).toEqual(["heavy"]);
  });

  it("rests every session when even the lightest costs more than the account may spend", () => {
    // 60 demanded, 6 to spend: neither 30 fits.
    expect(
      climbing([
        atFloor({
          id: "a",
          load: 30,
          shed: 0.9
        }),
        atFloor({
          id: "b",
          load: 30,
          shed: 0.9
        })
      ])
    ).toEqual(["a", "b"]);
  });

  it("rests a lone session that is over budget", () => {
    const lone = atFloor({
      id: "only",
      load: 10,
      shed: 0.5
    });
    expect(climbing([lone])).toEqual(["only"]);
  });
});

describe("planRound keeps as many running as the budget pays for", () => {
  function atFloor({ id, load }: { id: string; load: number }) {
    return session({
      id,
      load,
      overPace: over({ shed: 0.4 })
    });
  }

  it("keeps two when two fit, lightest first", () => {
    // 105 demanded, 63 to spend: 10 and 20 fit, a third at 35 would not.
    const { plan } = round({
      reports: oneWindow([
        atFloor({
          id: "a",
          load: 10
        }),
        atFloor({
          id: "b",
          load: 20
        }),
        atFloor({
          id: "c",
          load: 35
        }),
        atFloor({
          id: "d",
          load: 40
        })
      ])
    });
    expect(plan.climb.map(climb => climb.sessionId)).toEqual(["c", "d"]);
  });
});
