import { describe, expect, it } from "vitest";

import { AbsenceSource } from "@/lib/types/absence";
import type { Absence } from "@/lib/types/absence";
import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import type { UsageWindow } from "@/lib/types/usage";
import { ABSENT_RATE_SHARE, absentTime, confidenceAt, paceShare } from "@/lib/usage/pacing/engine/rate/absence-plan";
import { assessPace } from "@/lib/usage/pacing/engine/rate/usage-pace";

// A week of endless work, paced step by step. The user is at the computer
// office hours every day; each case differs in what is known about that.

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
const ARRIVES = 9;
const LEAVES = 17;
const CALENDAR_BELIEF = 1;
const HABIT_BELIEF = 0.7;
/** The week's totals may differ by this much, in percent of the window. */
const TOTAL_DRIFT = 1;
/** The whole window. */
const WHOLE_WINDOW = 100;
/** The day some cases are about. */
const SPECIAL_DAY = 2;
const NOON = 12;

function timeAt({ day, hour }: { day: number; hour: number }) {
  return START + day * DAY_MS + hour * HOUR_MS;
}

function absence({
  from,
  until,
  confidence,
  source
}: {
  from: number;
  until: number;
  confidence: number;
  source: Absence["source"];
}) {
  return {
    start: from,
    end: until,
    confidence,
    source
  } satisfies Absence;
}

/** The evenings and nights the hours of the week would teach. */
const NIGHTS = Array.from({ length: DAYS + 1 }, (_, day) =>
  absence({
    from: timeAt({
      day: day - 1,
      hour: LEAVES
    }),
    until: timeAt({
      day,
      hour: ARRIVES
    }),
    confidence: HABIT_BELIEF,
    source: AbsenceSource.enum.habit
  })
);

/** An hour's meeting away from the desk every day. */
const MEETINGS = Array.from({ length: DAYS }, (_, day) =>
  absence({
    from: timeAt({
      day,
      hour: NOON
    }),
    until: timeAt({
      day,
      hour: NOON + 1
    }),
    confidence: CALENDAR_BELIEF,
    source: AbsenceSource.enum.calendar
  })
);

const DAY_OFF = absence({
  from: timeAt({
    day: SPECIAL_DAY,
    hour: 0
  }),
  until: timeAt({
    day: SPECIAL_DAY + 1,
    hour: 0
  }),
  confidence: CALENDAR_BELIEF,
  source: AbsenceSource.enum.calendar
});

interface Case {
  /** What the calendar and the hours foretell, as seen at a time. */
  foretold: (now: number) => Absence[];
  /** Whether the user is at the computer. */
  isThere: (now: number) => boolean;
  /** Whether PADE is told so. */
  isWatched: boolean;
}

function isOfficeHour(time: number) {
  const hour = ((time - START) % DAY_MS) / HOUR_MS;
  return hour >= ARRIVES && hour < LEAVES;
}

function isInside({ absences, time }: { absences: Absence[]; time: number }) {
  return absences.some(each => each.start <= time && time < each.end);
}

/** The calendar stretches, and the habit wherever the calendar is silent. */
function merged({ calendar, habit }: { calendar: Absence[]; habit: Absence[] }) {
  const quiet = habit.filter(each => !calendar.some(event => event.start < each.end && each.start < event.end));
  return [...calendar, ...quiet].sort((first, second) => first.start - second.start);
}

const CASES = {
  nothingKnown: {
    foretold: () => [],
    isThere: isOfficeHour,
    isWatched: false
  },
  liveOnly: {
    foretold: () => [],
    isThere: isOfficeHour,
    isWatched: true
  },
  habit: {
    foretold: () => NIGHTS,
    isThere: isOfficeHour,
    isWatched: true
  },
  meetings: {
    foretold: () => MEETINGS,
    isThere: time =>
      isOfficeHour(time) &&
      !isInside({
        absences: MEETINGS,
        time
      }),
    isWatched: true
  },
  dayOff: {
    foretold: () =>
      merged({
        calendar: [DAY_OFF],
        habit: NIGHTS
      }),
    isThere: time =>
      isOfficeHour(time) &&
      !isInside({
        absences: [DAY_OFF],
        time
      }),
    isWatched: true
  },
  /** The event is cancelled after time was already lent from it. */
  cancelled: {
    foretold: now =>
      now <
      timeAt({
        day: 1,
        hour: NOON
      })
        ? [DAY_OFF]
        : [],
    isThere: isOfficeHour,
    isWatched: true
  },
  /** The calendar says away and the user works through it. */
  conflicting: {
    foretold: () =>
      merged({
        calendar: [DAY_OFF],
        habit: NIGHTS
      }),
    isThere: isOfficeHour,
    isWatched: true
  }
} satisfies Record<string, Case>;

/** What the backend makes of the live signal (`presence/forecast.rs`): here,
 *  what is under way is dropped; away, the next quarter hour is believed away
 *  the more the longer it has lasted. */
function corrected({ foretold, now, awaySince }: { foretold: Absence[]; now: number; awaySince: number | null }) {
  const current = foretold.find(each => each.start <= now && now < each.end);
  const others = foretold.filter(each => each !== current && each.end > now);
  if (awaySince === null) {
    return others;
  }

  const lasted = now - awaySince;
  const seen = lasted / (lasted + STEP_MS);
  const believed = current?.confidence ?? 0;
  const end = Math.min(current?.end ?? now + STEP_MS, now + STEP_MS);
  const live = absence({
    from: now,
    until: end,
    confidence: believed + (1 - believed) * seen,
    source: current?.source ?? AbsenceSource.enum.live
  });
  const rest =
    current !== undefined && current.end > end
      ? [
          {
            ...current,
            start: end
          }
        ]
      : [];
  return [live, ...rest, ...others].sort((first, second) => first.start - second.start);
}

function weekly({ used, absences }: { used: number; absences: Absence[] }) {
  return {
    windows: [
      {
        key: "seven_day",
        kind: UsageWindowKind.enum.weekly,
        label: "Weekly",
        utilization: used,
        resetsAt: new Date(RESET).toISOString(),
        budget: TARGET,
        absences
      } satisfies UsageWindow
    ],
    plan: "Max",
    source: "test",
    credits: CreditsState.enum.off
  };
}

function simulate({ foretold, isThere, isWatched }: Case) {
  const present = Array.from({ length: DAYS }, () => 0);
  const absent = Array.from({ length: DAYS }, () => 0);
  let presentTime = 0;
  let absentSteps = 0;
  let used = 0;
  let largestStep = 0;
  let awaySince: number | null = null;
  let previousSpent = 0;
  /** The least a return sped work up by: the first step back over the last one
   *  away. */
  let slowestReturn = Number.POSITIVE_INFINITY;
  /** The least a foretold-away step spent, against an even spread. */
  let lowestAbsentShare = Number.POSITIVE_INFINITY;
  for (let now = START; now < RESET; now += STEP_MS) {
    const isHere = isThere(now);
    const isReturn = isHere && awaySince !== null;
    awaySince = isHere ? null : (awaySince ?? now);
    const absences = isWatched
      ? corrected({
          foretold: foretold(now),
          now,
          awaySince
        })
      : foretold(now);
    const binding = assessPace({
      account: weekly({
        used,
        absences
      }),
      now,
      isPaused: false,
      rateOf: () => DEMAND
    });
    const spent = Math.min(1, binding?.keep ?? 1) * DEMAND * STEP_MS;
    const isForetoldAway =
      confidenceAt({
        plan: absences,
        at: now
      }) > 0;
    const isHeldToPlan = isForetoldAway && now < RESET - FINAL_STRETCH_MS;
    if (isHeldToPlan) {
      const evenStep = ((TARGET - used) / (RESET - now)) * STEP_MS;
      lowestAbsentShare = Math.min(lowestAbsentShare, spent / evenStep);
    }

    const isJudgedReturn = isReturn && now < RESET - FINAL_STRETCH_MS;
    if (isJudgedReturn) {
      slowestReturn = Math.min(slowestReturn, spent / previousSpent);
    }

    previousSpent = spent;
    used += spent;
    largestStep = Math.max(largestStep, spent);
    const day = Math.floor((now - START) / DAY_MS);
    if (isHere) {
      present[day] = (present[day] ?? 0) + spent;
      presentTime += STEP_MS;
    } else {
      absent[day] = (absent[day] ?? 0) + spent;
      absentSteps += STEP_MS;
    }
  }

  function sum(days: number[]) {
    let total = 0;
    for (const spent of days) {
      total += spent;
    }

    return total;
  }

  return {
    present,
    absent,
    total: used,
    largestStep,
    lowestAbsentShare,
    slowestReturn,
    /** Percent of the window spent per hour here, and per hour away. */
    presentPerHour: (sum(present) / presentTime) * HOUR_MS,
    absentPerHour: (sum(absent) / absentSteps) * HOUR_MS
  };
}

const RESULTS = {
  nothingKnown: simulate(CASES.nothingKnown),
  liveOnly: simulate(CASES.liveOnly),
  habit: simulate(CASES.habit),
  meetings: simulate(CASES.meetings),
  dayOff: simulate(CASES.dayOff),
  cancelled: simulate(CASES.cancelled),
  conflicting: simulate(CASES.conflicting)
} satisfies Record<keyof typeof CASES, ReturnType<typeof simulate>>;

describe("work while you're here, spaced out while you're away", () => {
  const baseline = RESULTS.nothingKnown;

  it("ends the week at the same total whatever is known", () => {
    for (const result of Object.values(RESULTS)) {
      expect(Math.abs(result.total - baseline.total)).toBeLessThan(TOTAL_DRIFT);
      expect(result.total).toBeLessThanOrEqual(WHOLE_WINDOW);
    }
  });

  it("spends faster while the user is here than while away, with any source", () => {
    for (const result of [RESULTS.liveOnly, RESULTS.habit, RESULTS.meetings, RESULTS.dayOff]) {
      expect(result.presentPerHour).toBeGreaterThan(result.absentPerHour);
      expect(result.presentPerHour).toBeGreaterThan(baseline.presentPerHour);
    }
  });

  it("never stops while the user is away", () => {
    for (const result of Object.values(RESULTS)) {
      expect(result.lowestAbsentShare).toBeGreaterThanOrEqual(ABSENT_RATE_SHARE);
      expect(result.absentPerHour).toBeGreaterThan(0);
    }
  });

  it("speeds up at once when the user returns", () => {
    for (const result of [RESULTS.liveOnly, RESULTS.habit, RESULTS.meetings]) {
      expect(result.slowestReturn).toBeGreaterThan(1);
    }
  });

  it("never bursts, on the user's return or as the forecast changes", () => {
    for (const result of Object.values(RESULTS)) {
      expect(result.largestStep).toBeLessThanOrEqual(baseline.largestStep / ABSENT_RATE_SHARE);
    }
  });

  it("is plain even pacing with nothing known", () => {
    expect(
      paceShare({
        plan: [],
        at: START,
        until: RESET
      })
    ).toBe(1);
  });

  it("counts every absence, and only what falls before the reset", () => {
    const crossing = {
      ...DAY_OFF,
      start: RESET - DAY_MS,
      end: RESET + 2 * DAY_MS
    };
    const total = absentTime({
      plan: [DAY_OFF, crossing],
      from: START,
      until: RESET
    });
    expect(total).toBe(2 * DAY_MS);
  });

  it("prints the days for the record", () => {
    for (const [name, result] of Object.entries(RESULTS)) {
      const days = result.present.map((spent, day) => `${spent.toFixed(1)}/${(result.absent[day] ?? 0).toFixed(1)}`);
      console.log(
        "ROW",
        name,
        days.join(" "),
        result.total.toFixed(1),
        result.presentPerHour.toFixed(2),
        result.absentPerHour.toFixed(2)
      );
    }
  });
});
