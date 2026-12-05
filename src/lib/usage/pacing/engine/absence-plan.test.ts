import { describe, expect, it } from "vitest";

import { AbsenceSource } from "@/lib/types/absence";
import type { Absence } from "@/lib/types/absence";
import type { PresenceReading } from "@/lib/types/presence";
import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import type { UsageWindow } from "@/lib/types/usage";
import { ABSENT_RATE_SHARE, absentTime, confidenceAt, paceShare } from "@/lib/usage/pacing/engine/absence-plan";
import { assessPace } from "@/lib/usage/pacing/engine/usage-pace";
import { absenceStatus, plannedAbsences, withPresenceBoost } from "@/lib/usage/pacing/presence/presence-boost";

// A week of endless work, paced step by step through the real path: a reading
// of what is foretold and who is here, the boost and the forecast on the weekly
// window, and the keep share it leaves.

/** A Monday midnight, local time. */
const START = new Date(2026, 9, 12, 0, 0, 0, 0).getTime();
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const DAYS = 7;
const RESET = START + DAYS * DAY_MS;
const STEP_MS = HOUR_MS / 4;
/** The last stretch lands on the limit whatever was planned. */
const FINAL_STRETCH_MS = 8 * HOUR_MS;
/** Demand no pace keeps up with, in percent per millisecond. */
const DEMAND = 3 / HOUR_MS;
const TARGET = 90;
const BOOST = 50;
const CALENDAR_BELIEF = 1;
const HABIT_BELIEF = 0.7;
/** How much of the unforeseen time the user is taken to be away. */
const UNPLANNED_AWAY = 0.2;
/** The week's totals may differ by this much, in percent of the window. */
const TOTAL_DRIFT = 1;
/** The target plus the little the burst allowance runs ahead of it. */
const LAST_STRETCH_CEILING = TARGET + 3;
/** The third day, the one every absence here is about. */
const AWAY_DAY = 2;
const NIGHT_HOURS = 8;
/** When a change of sources happens: the second day's noon. */
const CHANGE_AT = START + DAY_MS + 12 * HOUR_MS;

function wholeDay({ day, confidence, source }: { day: number; confidence: number; source: Absence["source"] }) {
  return {
    start: START + day * DAY_MS,
    end: START + (day + 1) * DAY_MS,
    confidence,
    source
  } satisfies Absence;
}

const EVENT_DAY = wholeDay({
  day: AWAY_DAY,
  confidence: CALENDAR_BELIEF,
  source: AbsenceSource.enum.calendar
});

const NIGHTS = Array.from(
  { length: DAYS },
  (_, day) =>
    ({
      start: START + day * DAY_MS,
      end: START + day * DAY_MS + NIGHT_HOURS * HOUR_MS,
      confidence: HABIT_BELIEF,
      source: AbsenceSource.enum.habit
    }) satisfies Absence
);

/** What the sources say at a time, as the backend would have merged them. */
interface Sources {
  absences: (now: number) => Absence[];
  isPresent: (now: number) => boolean | null;
}

function isNight(time: number) {
  return (time - START) % DAY_MS < NIGHT_HOURS * HOUR_MS;
}

function isAwayDay(time: number) {
  return time >= EVENT_DAY.start && time < EVENT_DAY.end;
}

const NOTHING: Sources = {
  absences: () => [],
  isPresent: () => null
};

const CALENDAR: Sources = {
  absences: () => [EVENT_DAY],
  isPresent: () => null
};

/** The learned nights, and Windows seeing the user away through them. */
const WINDOWS: Sources = {
  absences: () => NIGHTS,
  isPresent: now => !isNight(now)
};

/** Calendar and hours: the calendar speaks for its day. */
const BOTH_ABSENCES = [...NIGHTS.filter(night => night.start !== EVENT_DAY.start), EVENT_DAY].sort(
  (first, second) => first.start - second.start
);

const AGREEING: Sources = {
  absences: () => BOTH_ABSENCES,
  isPresent: now => !isNight(now) && !isAwayDay(now)
};

/** The calendar says away, and the user is there all day. */
const CONFLICTING: Sources = {
  absences: () => BOTH_ABSENCES,
  isPresent: now => !isNight(now)
};

/** The event is cancelled after time was already borrowed from it. */
const DROPPED: Sources = {
  absences: now => (now < CHANGE_AT ? [EVENT_DAY] : []),
  isPresent: () => null
};

/** The hours promise a day away that never comes. */
const WRONG_PREDICTION: Sources = {
  absences: () => [
    wholeDay({
      day: AWAY_DAY,
      confidence: HABIT_BELIEF,
      source: AbsenceSource.enum.habit
    })
  ],
  isPresent: () => true
};

function readingAt({ sources, now }: { sources: Sources; now: number }) {
  return {
    isPresent: sources.isPresent(now),
    distrust: null,
    unplannedAwayShare: UNPLANNED_AWAY,
    absences: sources.absences(now).filter(absence => absence.end > now)
  } satisfies PresenceReading;
}

function weeklyAt({ sources, used, now }: { sources: Sources; used: number; now: number }) {
  const reading = readingAt({
    sources,
    now
  });
  const boosted = withPresenceBoost({
    account: {
      windows: [
        {
          key: "seven_day",
          kind: UsageWindowKind.enum.weekly,
          label: "Weekly",
          utilization: used,
          resetsAt: new Date(RESET).toISOString(),
          budget: TARGET
        } satisfies UsageWindow
      ],
      plan: "Max",
      source: "test",
      credits: CreditsState.enum.off
    },
    boostPercentage: BOOST,
    readingOf: () => reading
  });
  const absences = plannedAbsences({
    reading,
    now
  });
  return {
    ...boosted,
    windows: boosted.windows.map(window => ({
      ...window,
      absences
    }))
  };
}

function simulate(sources: Sources) {
  const days = Array.from({ length: DAYS }, () => 0);
  let used = 0;
  let largestStep = 0;
  /** The least an absent step spent, against an even spread of what was left. */
  let lowestAbsentShare = Number.POSITIVE_INFINITY;
  for (let now = START; now < RESET - FINAL_STRETCH_MS; now += STEP_MS) {
    const account = weeklyAt({
      sources,
      used,
      now
    });
    const binding = assessPace({
      account,
      now,
      isPaused: false,
      rateOf: () => DEMAND
    });
    const spent = Math.min(1, binding?.keep ?? 1) * DEMAND * STEP_MS;
    const isAbsent =
      confidenceAt({
        plan: account.windows[0]?.absences,
        at: now
      }) > 0;
    if (isAbsent) {
      const evenStep = ((TARGET - used) / (RESET - now)) * STEP_MS;
      lowestAbsentShare = Math.min(lowestAbsentShare, spent / evenStep);
    }

    used += spent;
    const day = Math.floor((now - START) / DAY_MS);
    days[day] = (days[day] ?? 0) + spent;
    largestStep = Math.max(largestStep, spent);
  }

  return {
    days,
    total: used,
    largestStep,
    lowestAbsentShare
  };
}

const MATRIX = {
  neither: NOTHING,
  calendar: CALENDAR,
  windows: WINDOWS,
  agreeing: AGREEING,
  conflicting: CONFLICTING,
  dropped: DROPPED,
  wrongPrediction: WRONG_PREDICTION
};

const RESULTS = {
  neither: simulate(MATRIX.neither),
  calendar: simulate(MATRIX.calendar),
  windows: simulate(MATRIX.windows),
  agreeing: simulate(MATRIX.agreeing),
  conflicting: simulate(MATRIX.conflicting),
  dropped: simulate(MATRIX.dropped),
  wrongPrediction: simulate(MATRIX.wrongPrediction)
} satisfies Record<keyof typeof MATRIX, ReturnType<typeof simulate>>;

describe("planning a week around what is foretold", () => {
  const baseline = RESULTS.neither;

  it("ends the week at the same total whatever the sources", () => {
    for (const result of Object.values(RESULTS)) {
      expect(Math.abs(result.total - baseline.total)).toBeLessThan(TOTAL_DRIFT);
      expect(result.total).toBeLessThanOrEqual(LAST_STRETCH_CEILING);
    }
  });

  it("uses more before a known day away, and goes on steadily through it", () => {
    const planned = RESULTS.calendar.days;
    expect((planned[0] ?? 0) + (planned[1] ?? 0)).toBeGreaterThan((baseline.days[0] ?? 0) + (baseline.days[1] ?? 0));
    expect(planned[AWAY_DAY]).toBeLessThan(baseline.days[AWAY_DAY] ?? 0);
  });

  it("keeps every absent hour at the floor or above, whatever was borrowed", () => {
    for (const result of Object.values(RESULTS)) {
      expect(result.lowestAbsentShare).toBeGreaterThanOrEqual(ABSENT_RATE_SHARE);
    }
  });

  it("never bursts, with any sources or as they change", () => {
    for (const result of Object.values(RESULTS)) {
      expect(result.largestStep).toBeLessThanOrEqual(baseline.largestStep / ABSENT_RATE_SHARE);
    }
  });

  it("goes on from what was spent when an event is cancelled", () => {
    const dropped = RESULTS.dropped.days;
    // What was borrowed is paid back, a little a day, not by a stop.
    expect(dropped[AWAY_DAY]).toBeGreaterThan((TARGET / DAYS) * ABSENT_RATE_SHARE);
  });

  it("drops a foretold absence while the user is in it", () => {
    const now = EVENT_DAY.start + 12 * HOUR_MS;
    const reading = readingAt({
      sources: CONFLICTING,
      now
    });
    const plan = plannedAbsences({
      reading,
      now
    });
    expect(
      confidenceAt({
        plan,
        at: now
      })
    ).toBe(0);
    expect(RESULTS.conflicting.days[AWAY_DAY]).toBeGreaterThan(RESULTS.agreeing.days[AWAY_DAY] ?? 0);
  });

  it("is today's even pacing through the same arithmetic with nothing foretold", () => {
    expect(
      paceShare({
        plan: [],
        at: START,
        until: RESET
      })
    ).toBe(1);
    const unknown = weeklyAt({
      sources: NOTHING,
      used: 0,
      now: START
    });
    expect(unknown.windows[0]?.absences).toEqual([]);
    expect(unknown.windows[0]?.presenceMultiplier).toBe(1);
  });

  it("counts every absence, and only what falls before the reset", () => {
    const crossing = {
      ...wholeDay({
        day: DAYS - 1,
        confidence: CALENDAR_BELIEF,
        source: AbsenceSource.enum.calendar
      }),
      end: RESET + 2 * DAY_MS
    };
    const total = absentTime({
      plan: [EVENT_DAY, crossing],
      from: START,
      until: RESET
    });
    expect(total).toBe(2 * DAY_MS);
  });

  it("says which source it is borrowing from", () => {
    function status(plan: Absence[]) {
      return absenceStatus({
        plan,
        resetAt: RESET,
        now: START + DAY_MS + 12 * HOUR_MS
      });
    }

    expect(status([EVENT_DAY])).toMatch(/^Using more now: you're away tomorrow from /);
    expect(
      status([
        {
          ...EVENT_DAY,
          source: AbsenceSource.enum.habit
        }
      ])
    ).toMatch(/^Using more now: you're usually away tomorrow from /);
    expect(status([])).toBeNull();
  });
});
