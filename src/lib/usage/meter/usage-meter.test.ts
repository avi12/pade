import { describe, expect, it } from "vitest";

import { type AccountUsage, type NoReading, NoReadingReason, UsageWindowKind } from "@/lib/types/usage";
import { Severity } from "@/lib/ui/severity";
import type { AgentGroup, Limit } from "@/lib/usage/groups/usage-model";
import { limitKey } from "@/lib/usage/groups/usage-spotlight";
import {
  groupSeverityClass,
  isJustReset,
  KEEP_LAST_READING_MS,
  limitTooltip,
  measuredAgentCount,
  noReadingFace,
  noReadingsOf,
  overflowCount,
  overflowLevel,
  pendingResetBoundaries,
  planCaption,
  severityClass,
  triggerPillGroups,
  USAGE_PANEL_LABEL,
  usageAriaLabel,
  withLastGoodReadings
} from "@/lib/usage/meter/usage-meter";

function makeLimit({ label, level }: { label: string; level: Severity }) {
  return {
    label,
    sub: "",
    reset: "",
    resetAt: "",
    percentage: 50,
    reading: "50%",
    level,
    kind: UsageWindowKind.enum.session,
    kindShort: "S",
    balance: "",
    isCarryingWork: false,
    isUncapped: false,
    boost: "",
    boostTooltip: ""
  } satisfies Limit;
}

function makeGroup({ id, levels, noReading = null }: { id: string; levels: Severity[]; noReading?: NoReading | null }) {
  return {
    id,
    name: id,
    shortName: id,
    plan: "",
    icon: "bolt",
    isUnknown: levels.length === 0,
    noReading,
    limits: levels.map((level, i) =>
      makeLimit({
        label: `limit ${i}`,
        level
      })
    )
  } satisfies AgentGroup;
}

function makeAccount(resets: (string | null)[]) {
  return {
    windows: resets.map((resetsAt, i) => ({
      key: `window-${i}`,
      kind: UsageWindowKind.enum.session,
      label: "Session",
      utilization: 10,
      resetsAt
    })),
    plan: "",
    source: ""
  } satisfies AccountUsage;
}

describe("severityClass", () => {
  it("paints warning and critical, and leaves normal and unknown bare", () => {
    expect(severityClass(Severity.WARNING)).toBe("warning");
    expect(severityClass(Severity.CRITICAL)).toBe("critical");
    expect(severityClass(Severity.NORMAL)).toBeUndefined();
    expect(severityClass(null)).toBeUndefined();
  });
});

describe("trigger pills and overflow", () => {
  const groups = [
    makeGroup({
      id: "claude",
      levels: [Severity.NORMAL]
    }),
    makeGroup({
      id: "codex",
      levels: [Severity.NORMAL]
    }),
    makeGroup({
      id: "gemini",
      levels: [Severity.WARNING]
    }),
    makeGroup({
      id: "opencode",
      levels: []
    })
  ];

  it("shows the first two agents as pills and folds the rest", () => {
    expect(triggerPillGroups(groups).map(group => group.id)).toEqual(["claude", "codex"]);
    expect(overflowCount(groups)).toBe(2);
    expect(overflowCount(groups.slice(0, 1))).toBe(0);
  });

  it("paints an agent with its worst limit's severity", () => {
    expect(
      groupSeverityClass(
        makeGroup({
          id: "codex",
          levels: [Severity.CRITICAL]
        })
      )
    ).toBe("critical");
    expect(
      groupSeverityClass(
        makeGroup({
          id: "opencode",
          levels: []
        })
      )
    ).toBeUndefined();
  });

  it("dots the overflow with the worst level any agent reaches", () => {
    expect(overflowLevel(groups)).toBe(Severity.WARNING);
    expect(
      overflowLevel([
        ...groups,
        makeGroup({
          id: "copilot",
          levels: [Severity.CRITICAL]
        })
      ])
    ).toBe(Severity.CRITICAL);
    expect(overflowLevel(groups.slice(0, 2))).toBeNull();
  });
});

describe("measuredAgentCount", () => {
  it("sums the agents that carry a severity", () => {
    expect(
      measuredAgentCount([
        {
          level: Severity.NORMAL,
          label: "ok",
          count: 2
        },
        {
          level: Severity.CRITICAL,
          label: "critical",
          count: 1
        }
      ])
    ).toBe(3);
  });
});

describe("usageAriaLabel", () => {
  it("names the panel when no agent runs", () => {
    expect(usageAriaLabel([])).toBe(USAGE_PANEL_LABEL);
  });

  it("reads every agent's limits", () => {
    expect(
      usageAriaLabel([
        makeGroup({
          id: "claude",
          levels: [Severity.NORMAL]
        })
      ])
    ).toBe("Usage - claude limit 0 50%");
  });
});

describe("isJustReset", () => {
  it("matches a limit by its agent and label", () => {
    const limit = makeLimit({
      label: "Session",
      level: Severity.NORMAL
    });
    const justReset = new Set([
      limitKey({
        agentId: "claude",
        limit
      })
    ]);
    expect(
      isJustReset({
        justReset,
        agentId: "claude",
        limit
      })
    ).toBe(true);
    expect(
      isJustReset({
        justReset,
        agentId: "codex",
        limit
      })
    ).toBe(false);
  });
});

describe("pendingResetBoundaries", () => {
  const now = Date.parse("2026-10-15T12:00:00Z");
  const past = "2026-10-15T11:00:00Z";
  const soon = "2026-10-15T13:00:00Z";
  const later = "2026-10-16T12:00:00Z";
  const accounts = new Map([
    ["claude", makeAccount([later, past, null])],
    ["codex", makeAccount([soon])],
    ["gemini", null]
  ]);

  it("finds a passed boundary not yet refreshed, and the soonest ahead", () => {
    const { expired, next } = pendingResetBoundaries({
      accounts,
      refreshed: new Set(),
      now
    });
    expect(expired?.value).toBe(past);
    expect(next?.value).toBe(soon);
  });

  it("skips a passed boundary already refreshed for", () => {
    expect(
      pendingResetBoundaries({
        accounts,
        refreshed: new Set([past]),
        now
      }).expired
    ).toBeUndefined();
  });

  it("has nothing pending without reset times", () => {
    expect(
      pendingResetBoundaries({
        accounts: new Map(),
        refreshed: new Set(),
        now
      })
    ).toEqual({
      expired: undefined,
      next: undefined
    });
  });
});

describe("withLastGoodReadings", () => {
  const reading = {
    windows: [],
    plan: "Max",
    source: "test"
  };
  const now = 1_000_000_000;

  it("shows a fresh reading and keeps it", () => {
    const { accounts, kept } = withLastGoodReadings({
      fresh: new Map([["claude", reading]]),
      kept: new Map(),
      now
    });
    expect(accounts.get("claude")).toBe(reading);
    expect(kept.get("claude")?.at).toBe(now);
  });

  it("rides out a refused reading on the last real one", () => {
    const { accounts } = withLastGoodReadings({
      fresh: new Map([["claude", null]]),
      kept: new Map([
        [
          "claude",
          {
            account: reading,
            at: now - KEEP_LAST_READING_MS + 1
          }
        ]
      ]),
      now
    });
    expect(accounts.get("claude")).toBe(reading);
  });

  it("lets a reading older than the limit go, and has nothing for an agent never read", () => {
    const { accounts } = withLastGoodReadings({
      fresh: new Map([
        ["claude", null],
        ["codex", null]
      ]),
      kept: new Map([
        [
          "claude",
          {
            account: reading,
            at: now - KEEP_LAST_READING_MS - 1
          }
        ]
      ]),
      now
    });
    expect(accounts.get("claude")).toBeNull();
    expect(accounts.get("codex")).toBeNull();
  });
});

describe("limitTooltip", () => {
  it("names the limit, its reading and its reset", () => {
    const weekly = {
      ...makeLimit({
        label: "Weekly",
        level: Severity.NORMAL
      }),
      reading: "21%",
      reset: "in 3d 4h"
    };
    expect(limitTooltip(weekly)).toBe("Weekly usage: 21%, resets in 3d 4h");
    expect(
      limitTooltip({
        ...weekly,
        sub: "weekly",
        label: "Opus",
        reset: ""
      })
    ).toBe("Opus usage (weekly): 21%");
    expect(
      limitTooltip({
        ...weekly,
        label: "Extra usage",
        sub: "monthly spend",
        reading: "$320.01",
        reset: ""
      })
    ).toBe("Extra usage (monthly spend): $320.01");
    expect(
      limitTooltip({
        ...weekly,
        label: "Premium interactions",
        kind: UsageWindowKind.enum.opaque,
        reading: "0%",
        reset: "in 7d 0h"
      })
    ).toBe("Premium interactions: 0%, resets in 7d 0h");
  });
});

describe("noReadingFace", () => {
  function groupWhy({ reason, signInCommand = null }: { reason: NoReadingReason; signInCommand?: string | null }) {
    return makeGroup({
      id: "OpenCode",
      levels: [],
      noReading: {
        reason,
        signInCommand
      }
    });
  }

  it("asks for a run to renew a lapsed sign-in, naming the CLI", () => {
    expect(
      noReadingFace(
        groupWhy({
          reason: NoReadingReason.enum.sign_in_expired,
          signInCommand: "codex"
        })
      )
    ).toEqual({
      label: "Run to refresh",
      hint: "Start codex once - it renews its sign-in as it runs",
      isState: true
    });
  });

  it("tells a signed-out agent how to sign in", () => {
    expect(
      noReadingFace(
        groupWhy({
          reason: NoReadingReason.enum.signed_out,
          signInCommand: "muse"
        })
      )?.hint
    ).toBe("Run muse to sign in");
  });

  it("says an agent with no usage source doesn't share it, quietly", () => {
    const face = noReadingFace(groupWhy({ reason: NoReadingReason.enum.no_source }));
    expect(face?.label).toBe("Not shared");
    expect(face?.isState).toBe(false);
    expect(face?.hint).toBe("OpenCode doesn't share its usage");
  });

  it("reads an unreachable vendor as a state of its own", () => {
    expect(noReadingFace(groupWhy({ reason: NoReadingReason.enum.unreachable }))?.label).toBe("No answer");
  });

  it("is nothing when the backend didn't say why", () => {
    expect(
      noReadingFace(
        makeGroup({
          id: "a",
          levels: []
        })
      )
    ).toBeNull();
  });
});

describe("planCaption", () => {
  it("shows the plan, else why there is no reading, else the plain fallback", () => {
    expect(
      planCaption({
        ...makeGroup({
          id: "codex",
          levels: []
        }),
        plan: "Codex plus"
      })
    ).toBe("Codex plus");
    expect(
      planCaption(
        makeGroup({
          id: "codex",
          levels: [],
          noReading: {
            reason: NoReadingReason.enum.sign_in_expired,
            signInCommand: "codex"
          }
        })
      )
    ).toBe("Run to refresh · Start codex once - it renews its sign-in as it runs");
    expect(
      planCaption(
        makeGroup({
          id: "codex",
          levels: []
        })
      )
    ).toBe("usage not available locally");
  });
});

describe("noReadingsOf", () => {
  it("keeps only the readings that say why there is none", () => {
    const why = {
      reason: NoReadingReason.enum.sign_in_expired,
      signInCommand: "codex"
    };
    const noReadings = noReadingsOf([
      [
        "codex",
        {
          account: null,
          noReading: why
        }
      ],
      [
        "claude",
        {
          account: makeAccount([]),
          noReading: null
        }
      ],
      ["copilot", null]
    ]);
    expect([...noReadings]).toEqual([["codex", why]]);
  });
});
