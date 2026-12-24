import { describe, expect, it } from "vitest";

import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import { paceForecasts } from "@/lib/usage/pacing/engine/rate/usage-pace";
import type { PaceForecast } from "@/lib/usage/pacing/engine/rate/usage-pace";
import {
  isPacingOn,
  pacingFacts,
  pacingFactText,
  pacingPreview,
  pacingResume,
  pacingWhen,
  spokenTime
} from "@/lib/usage/pacing/engine/steps/pacing-policy";

const NOW = new Date(2026, 9, 15, 12, 0, 0, 0).getTime();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function forecast({
  utilization,
  runsOutIn,
  resetsIn,
  keep = 1
}: {
  utilization: number;
  runsOutIn: number | null;
  resetsIn: number;
  keep?: number | null;
}) {
  return {
    window: {
      key: "five_hour",
      kind: UsageWindowKind.enum.session,
      label: "Session",
      utilization,
      resetsAt: new Date(NOW + resetsIn).toISOString()
    },
    resetAt: NOW + resetsIn,
    runOutAt: runsOutIn === null ? null : NOW + runsOutIn,
    isMeasured: true,
    keep
  } satisfies PaceForecast;
}

function sessionPreview({
  slowedCount = 0,
  ...shape
}: Parameters<typeof forecast>[0] & {
  slowedCount?: number;
}) {
  return pacingPreview({
    forecast: forecast(shape),
    slowedCount,
    now: NOW
  });
}

describe("isPacingOn", () => {
  it("is on unless turned off", () => {
    expect(isPacingOn({})).toBe(true);
    expect(isPacingOn({ paceUsage: true })).toBe(true);
    expect(isPacingOn({ paceUsage: false })).toBe(false);
  });
});

describe("pacingPreview", () => {
  it("slows the week once it spends faster than what is left lasts", () => {
    const resetsIn = 3 * DAY_MS;
    const preview = pacingPreview({
      forecast:
        paceForecasts({
          account: {
            windows: [
              {
                key: "seven_day",
                kind: UsageWindowKind.enum.weekly,
                label: "Weekly",
                utilization: 90,
                resetsAt: new Date(NOW + resetsIn).toISOString()
              }
            ],
            plan: "Max",
            source: "test",
            credits: CreditsState.enum.off
          },
          now: NOW,
          rateOf: () => 2 / HOUR_MS,
          dailyRateOf: () => null
        }).weekly ?? null,
      slowedCount: 0,
      now: NOW
    });
    expect(preview?.utilization).toBe(90);
    expect(preview?.action).toBe("Slowing down the next working session");
  });

  it("says when it runs out at this pace, and how many sessions it slows", () => {
    const preview = sessionPreview({
      utilization: 80,
      runsOutIn: HOUR_MS,
      resetsIn: 3 * HOUR_MS,
      slowedCount: 2
    });
    expect(preview?.pace).toMatch(/^At this pace: runs out /v);
    expect(preview?.action).toBe("Slowing 2 sessions so it lasts");
  });

  it("slows the next working session once the window keeps less than its spend", () => {
    expect(
      sessionPreview({
        utilization: 99,
        runsOutIn: 2 * MINUTE_MS,
        resetsIn: 16 * MINUTE_MS,
        keep: 0.4
      })?.action
    ).toBe("Slowing down the next working session");
  });

  it("leaves a pace inside the slack alone", () => {
    const preview = sessionPreview({
      utilization: 80,
      runsOutIn: 3 * HOUR_MS - 20 * MINUTE_MS,
      resetsIn: 3 * HOUR_MS,
      keep: 0.97
    });
    expect(preview?.action).toBe("On pace - nothing to slow");
  });

  it("tells a pace still being measured from one that lasts", () => {
    const measuring = pacingPreview({
      forecast: {
        ...forecast({
          utilization: 50,
          runsOutIn: null,
          resetsIn: HOUR_MS
        }),
        isMeasured: false
      },
      slowedCount: 0,
      now: NOW
    });
    expect(measuring?.pace).toBe("Measuring the pace");
    expect(
      sessionPreview({
        utilization: 50,
        runsOutIn: null,
        resetsIn: HOUR_MS
      })?.pace
    ).toBe("At this pace: lasts until the reset");
  });

  it("shows nothing for a limit not read yet", () => {
    expect(
      pacingPreview({
        forecast: null,
        slowedCount: 0,
        now: NOW
      })
    ).toBeNull();
  });
});

describe("pacingFacts", () => {
  it("lists only what pacing knows, in order, each time kept apart", () => {
    const resume = pacingResume({
      isStopped: false,
      resumesAt: NOW + DAY_MS,
      original: "Opus 5.5"
    });
    expect(
      pacingFacts({
        verdict: {
          windowKind: UsageWindowKind.enum.session,
          utilization: 85,
          readyAt: NOW + HOUR_MS
        },
        choice: {
          current: "Sonnet 5.5",
          original: "Opus 5.5"
        },
        resume
      })
    ).toEqual([
      {
        text: "session window at 85% - spending faster than it lasts, back on pace",
        time: NOW + HOUR_MS
      },
      {
        text: "Runs Sonnet 5.5 - normally Opus 5.5",
        time: null
      },
      {
        text: "Back to Opus 5.5",
        time: NOW + DAY_MS
      }
    ]);
  });

  it("says when a weekly window is back on pace", () => {
    const [verdict] = pacingFacts({
      verdict: {
        windowKind: UsageWindowKind.enum.weekly,
        utilization: 80,
        readyAt: NOW + DAY_MS
      },
      choice: null,
      resume: pacingResume({
        isStopped: true,
        resumesAt: null,
        original: null
      })
    });
    expect(verdict).toEqual({
      text: "weekly window at 80% - spending faster than it lasts, back on pace",
      time: NOW + DAY_MS
    });
  });
});

describe("pacingWhen", () => {
  it("reads a time as a clock time or as a countdown", () => {
    const time = NOW + HOUR_MS;
    expect(
      pacingWhen({
        time,
        now: NOW,
        isCountdown: false
      })
    ).toBe(
      `at ${spokenTime({
        time,
        now: NOW
      })}`
    );
    expect(
      pacingWhen({
        time,
        now: NOW,
        isCountdown: true
      })
    ).toBe("in 1h 0m");
  });

  it("falls back to the clock for a time already past", () => {
    expect(
      pacingWhen({
        time: NOW - HOUR_MS,
        now: NOW,
        isCountdown: true
      })
    ).toMatch(/^at /v);
  });
});

describe("pacingResume", () => {
  it("says when a paused session continues, as the badge's hint reads it", () => {
    const fact = pacingResume({
      isStopped: true,
      resumesAt: NOW + HOUR_MS,
      original: "Opus 5.5"
    });
    expect(
      pacingFactText({
        fact,
        now: NOW
      })
    ).toBe(
      `Continues at ${spokenTime({
        time: NOW + HOUR_MS,
        now: NOW
      })}`
    );
  });

  it("names the model and effort a slowed session goes back to", () => {
    expect(
      pacingResume({
        isStopped: false,
        resumesAt: NOW + HOUR_MS,
        original: "Opus 5.5 · high effort"
      }).text
    ).toBe("Back to Opus 5.5 · high effort");
  });

  it("falls back to the pace when no time is known yet", () => {
    expect(
      pacingResume({
        isStopped: true,
        resumesAt: null,
        original: null
      })
    ).toEqual({
      text: "Continues once usage is back on pace",
      time: null
    });
  });
});

describe("pacingPreview under a weekly target", () => {
  function weeklyPreview({ utilization, runsOutIn }: { utilization: number; runsOutIn: number }) {
    return pacingPreview({
      forecast: {
        window: {
          key: "seven_day",
          kind: UsageWindowKind.enum.weekly,
          label: "Weekly",
          utilization,
          budget: 90
        },
        resetAt: NOW + DAY_MS,
        runOutAt: NOW + runsOutIn,
        isMeasured: true,
        keep: 0.5
      },
      slowedCount: 6,
      now: NOW
    });
  }

  it("speaks of the target rather than of the whole week", () => {
    // 13% left lasts 3 days, so the 3% up to the target lasts well under one.
    const preview = weeklyPreview({
      utilization: 87,
      runsOutIn: 3 * DAY_MS
    });

    expect(preview?.pace).toMatch(/^At this pace: passes 90% /v);
    expect(preview?.action).toBe("Slowing 6 sessions to keep within 90%");
  });

  it("says so once usage is past the target", () => {
    expect(
      weeklyPreview({
        utilization: 93,
        runsOutIn: DAY_MS
      })?.pace
    ).toBe("Already past your 90% target");
  });
});
