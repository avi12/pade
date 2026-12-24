// Usage pacing's policy - one switch, and one built-in way of pacing. Pure, so
// the Config panel and the pacing store read one definition.
//
// The goal: get as much done as possible within each usage window. A short
// break before a reset is fine; a long one is what pacing is there to prevent.
// While an account spends faster than what is left lasts, pacing slows its
// agents only as much as that needs, mildest first: turn the effort down, move
// to a cheaper model, give short rests between stretches of work, and - with
// nothing left to spend - stop until there's room. Each step undoes itself
// as room comes back, a stopped agent continues on its own, and everything
// reverts as the window is about to reset.

import { PacingStep } from "@/lib/types/pacing";
import type { Prefs } from "@/lib/types/settings";
import type { UsageWindowKind } from "@/lib/types/usage";
import { resetCountdown } from "@/lib/usage/groups/reset-time";
import { windowName } from "@/lib/usage/pacing/engine/rate/paced-windows";
import { isForecastOverPace } from "@/lib/usage/pacing/engine/rate/usage-pace";
import type { PaceForecast } from "@/lib/usage/pacing/engine/rate/usage-pace";
import { DEFAULT_WEEKLY_TARGET_PERCENTAGE } from "@/lib/usage/pacing/target/weekly-target";
import { formatCount, formatPercent } from "@/lib/util/format";

const FULL_PERCENTAGE = 100;

/** Every step, in the order pacing climbs them. */
export const PACING_STEP_ORDER = [
  PacingStep.enum.effort,
  PacingStep.enum.model,
  PacingStep.enum.rest,
  PacingStep.enum.stop
] as const;

/** How a paced session's popover names each step it has taken. */
export const PACING_STEP_TEXT: Record<PacingStep, string> = {
  [PacingStep.enum.effort]: "Lower effort",
  [PacingStep.enum.model]: "Cheaper model",
  [PacingStep.enum.rest]: "Rests between work",
  [PacingStep.enum.stop]: "Stopped until there's room"
};

export const MILLISECONDS_PER_MINUTE = 60_000;

/** Whether pacing runs - on unless the user turned it off. */
export function isPacingOn(prefs: Pick<Prefs, "paceUsage">) {
  return prefs.paceUsage !== false;
}

const CLOCK = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "short" });
const DAY_AND_CLOCK = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit"
});

/** A time as pacing says it - the clock alone today, with the weekday after. */
export function spokenTime({ time, now }: { time: number; now: number }) {
  const isToday = DAY.format(time) === DAY.format(now);
  return isToday ? CLOCK.format(time) : DAY_AND_CLOCK.format(time);
}

/** One line pacing says about a session, with the time it ends on kept apart,
 *  so the popover can read that time either way (`pacingWhen`). */
interface PacingFact {
  text: string;
  time: number | null;
}

/** A time as a fact ends on: "at 2:49 PM", or as a countdown, "in 6h 59m". */
export function pacingWhen({ time, now, isCountdown }: { time: number; now: number; isCountdown: boolean }) {
  const countdown = resetCountdown({
    iso: new Date(time).toISOString(),
    now
  });
  if (isCountdown && countdown !== "") {
    return countdown;
  }

  return `at ${spokenTime({
    time,
    now
  })}`;
}

/** A fact as one plain line, its time as a clock time - for the tab badge's hint. */
export function pacingFactText({ fact, now }: { fact: PacingFact; now: number }) {
  if (fact.time === null) {
    return fact.text;
  }

  return `${fact.text} ${pacingWhen({
    time: fact.time,
    now,
    isCountdown: false
  })}`;
}

/** When a held session is back to normal - its tab badge's hint and its
 *  popover both say it. A paused session continues; a slowed one goes back to
 *  its own model and effort. */
export function pacingResume({
  isStopped,
  resumesAt,
  original
}: {
  isStopped: boolean;
  resumesAt: number | null;
  original: string | null;
}) {
  const resume = isStopped ? "Continues" : `Back to ${original ?? "its usual model and effort"}`;
  if (resumesAt === null) {
    return {
      text: `${resume} once usage is back on pace`,
      time: null
    };
  }

  return {
    text: resume,
    time: resumesAt
  };
}

/** The facts a paced session's popover lists: why it is held (its window and
 *  when it would run out), what it runs instead of its own choice, and when it
 *  is back to normal (`pacingResume`). */
export function pacingFacts({
  verdict,
  choice,
  resume
}: {
  verdict: {
    windowKind: UsageWindowKind;
    utilization: number;
    readyAt: number;
  } | null;
  choice: {
    current: string;
    original: string;
  } | null;
  resume: PacingFact;
}) {
  const facts: PacingFact[] = [];
  if (verdict !== null) {
    facts.push(verdictFact(verdict));
  }

  if (choice !== null) {
    facts.push({
      text: `Runs ${choice.current} - normally ${choice.original}`,
      time: null
    });
  }

  facts.push(resume);
  return facts;
}

/** Why a window holds a session: it spends faster than what is left lasts to
 *  its reset, and when it would be back on pace. */
function verdictFact(verdict: NonNullable<Parameters<typeof pacingFacts>[0]["verdict"]>) {
  return {
    text: `${windowName(verdict.windowKind)} window at ${formatPercent(verdict.utilization)} - spending faster than it lasts, back on pace`,
    time: verdict.readyAt
  };
}

/** The Config panel's live line for one window (`paceForecasts`): how much is
 *  spent and when it resets, when it runs out at this pace, and what pacing is
 *  doing about it. A null forecast is a window not yet read. */
export function pacingPreview({
  forecast,
  slowedCount,
  now
}: {
  forecast: PaceForecast | null;
  /** Sessions pacing is slowing right now. */
  slowedCount: number;
  now: number;
}) {
  if (forecast === null) {
    return null;
  }

  return {
    name: windowName(forecast.window.kind),
    utilization: forecast.window.utilization,
    resets: `resets ${spokenTime({
      time: forecast.resetAt,
      now
    })}`,
    pace: paceText({
      forecast,
      now
    }),
    action: actionText({
      forecast,
      slowedCount
    })
  };
}

const LASTS_UNTIL_RESET_TEXT = "At this pace: lasts until the reset";

/** The share of a weekly window its target stops short of 100%, or null where
 *  the whole window is there to spend. */
function targetOf({ window }: PaceForecast) {
  if (window.kind !== "weekly") {
    return null;
  }

  const target = window.budget ?? DEFAULT_WEEKLY_TARGET_PERCENTAGE;
  return target < FULL_PERCENTAGE ? target : null;
}

/** The weekly line speaks about the target, which is what pacing spreads to -
 *  not about the 100% it never means to reach. */
function targetText({ forecast, target, now }: { forecast: PaceForecast; target: number; now: number }) {
  const { runOutAt, window, resetAt } = forecast;
  const goal = formatPercent(target);
  if (window.utilization >= target) {
    return `Already past your ${goal} target`;
  }

  const staysWithin = `At this pace: stays within ${goal} until the reset`;
  if (runOutAt === null) {
    return staysWithin;
  }

  const share = (target - window.utilization) / (FULL_PERCENTAGE - window.utilization);
  const passesAt = now + (runOutAt - now) * share;
  const isPastReset = passesAt >= resetAt;
  return isPastReset
    ? staysWithin
    : `At this pace: passes ${goal} ${spokenTime({
        time: passesAt,
        now
      })}`;
}

function paceText({ forecast, now }: { forecast: PaceForecast; now: number }) {
  if (!forecast.isMeasured) {
    return "Measuring the pace";
  }

  const target = targetOf(forecast);
  if (target !== null) {
    return targetText({
      forecast,
      target,
      now
    });
  }

  const { runOutAt } = forecast;
  if (runOutAt === null) {
    return LASTS_UNTIL_RESET_TEXT;
  }

  const isRunOutAfterReset = runOutAt >= forecast.resetAt;
  if (isRunOutAfterReset) {
    return LASTS_UNTIL_RESET_TEXT;
  }

  return `At this pace: runs out ${spokenTime({
    time: runOutAt,
    now
  })}`;
}

function actionText({ forecast, slowedCount }: { forecast: PaceForecast; slowedCount: number }) {
  if (slowedCount > 0) {
    const sessions = slowedCount === 1 ? "1 session" : `${formatCount(slowedCount)} sessions`;
    const target = targetOf(forecast);
    const goal = target === null ? "so it lasts" : `to keep within ${formatPercent(target)}`;
    return `Slowing ${sessions} ${goal}`;
  }

  return isForecastOverPace(forecast) ? "Slowing down the next working session" : "On pace - nothing to slow";
}
