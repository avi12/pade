// "Work more while I'm away": the weekly window may spend faster while the user
// is away (Windows says inactive, or the session is locked) and correspondingly
// slower while they are at the computer.
//
//     multiplier = (1 + boost * away now) / (1 + boost * away share still ahead)
//
// This answers idle nobody foresaw. What is foretold ahead is
// `engine/absence-plan`'s: the share here counts only what is still assumed, and
// a foretold moment takes the boost only as far as it is doubted. The weekly
// total and target stay as they are either way. The verdict, the share and the
// forecast come from the backend (src-tauri/src/presence); while nothing says
// whether the user is here, the multiplier is 1.

import { AbsenceSource } from "@/lib/types/absence";
import type { Absence, AbsencePlan } from "@/lib/types/absence";
import type { PresenceReading } from "@/lib/types/presence";
import { PresenceDistrust } from "@/lib/types/presence";
import type { AccountUsage } from "@/lib/types/usage";
import { paceShare } from "@/lib/usage/pacing/engine/absence-plan";
import { spokenTime } from "@/lib/usage/pacing/engine/pacing-policy";
import { BoostBar } from "@/lib/usage/pacing/engine/usage-pace";
import type { presenceEffect } from "@/lib/usage/pacing/engine/usage-pace";
import { formatPercent } from "@/lib/util/format";
import { z } from "@/lib/zod";

export const MINIMUM_PRESENCE_BOOST_PERCENTAGE = 5;
export const MAXIMUM_PRESENCE_BOOST_PERCENTAGE = 50;
export const DEFAULT_PRESENCE_BOOST_PERCENTAGE = 50;
const FULL_PERCENTAGE = 100;

export const PresenceBoostPercentage = z.coerce
  .number()
  .int()
  .min(MINIMUM_PRESENCE_BOOST_PERCENTAGE)
  .max(MAXIMUM_PRESENCE_BOOST_PERCENTAGE);

const FALLBACK_REASONS: Record<PresenceDistrust, string> = {
  [PresenceDistrust.enum.notRegistered]: "Windows won't report whether you're here",
  [PresenceDistrust.enum.noSignal]: "Windows hasn't said whether you're here yet",
  [PresenceDistrust.enum.neverAway]: "Windows can't tell when you're away",
  [PresenceDistrust.enum.contradicted]: "Windows said you were away while you were typing"
};

/** How much faster (above 1) or slower (below 1) a weekly window may spend now. */
export function presenceMultiplier({
  reading,
  boostPercentage
}: {
  reading: PresenceReading | null;
  boostPercentage: number;
}) {
  const isUnknown = reading === null || reading.isPresent === null;
  if (isUnknown) {
    return 1;
  }

  const boost = boostPercentage / FULL_PERCENTAGE;
  const awayNow = reading.isPresent ? 0 : 1;
  return (1 + boost * awayNow) / (1 + boost * reading.unplannedAwayShare);
}

/** The forecast to plan around: the reading's, without what is under way once
 *  the live signal says the user is here after all. */
export function plannedAbsences({ reading, now }: { reading: PresenceReading; now: number }) {
  return reading.isPresent === true
    ? reading.absences.filter(absence => absence.start > now || absence.end <= now)
    : reading.absences;
}

function isCalendarAbsence({ source }: Pick<Absence, "source">) {
  return source === AbsenceSource.enum.calendar;
}

/** What the card says once Windows' own history is part of the forecast. */
export function windowsHistoryNote(plan: AbsencePlan = []) {
  const isUsed = plan.some(absence => absence.source === AbsenceSource.enum.windowsHistory);
  return isUsed ? "Your usual hours include Windows' own usage history" : null;
}

/** The calendar's absences, or the habit's, that follow on from each other, as
 *  one. */
function runs(plan: AbsencePlan) {
  /** Each run, with its length counted by how much it is believed. */
  const merged: (Pick<Absence, "start" | "end" | "source"> & Record<"weighed", number>)[] = [];
  for (const absence of plan) {
    const last = merged.at(-1);
    const weighed = (absence.end - absence.start) * absence.confidence;
    const isFollowingOn =
      last !== undefined && isCalendarAbsence(last) === isCalendarAbsence(absence) && last.end >= absence.start;
    if (isFollowingOn) {
      last.end = absence.end;
      last.weighed += weighed;
    } else {
      merged.push({
        start: absence.start,
        end: absence.end,
        source: absence.source,
        weighed
      });
    }
  }

  return merged;
}

/** A pace this close to the even one is not worth a line. */
const NOTABLE_PACE_CHANGE = 0.01;

/** "from HH:MM", saying "tomorrow" when it is. */
function fromWhen({ time, now }: { time: number; now: number }) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = new Date(time).toDateString() === tomorrow.toDateString();
  const spoken = spokenTime({
    time,
    now: isTomorrow ? time : now
  });
  return isTomorrow ? `tomorrow from ${spoken}` : `from ${spoken}`;
}

/** The line about what the forecast is doing to the weekly pace, or null when
 *  nothing worth saying. */
export function absenceStatus({ plan = [], resetAt, now }: { plan?: AbsencePlan; resetAt: number; now: number }) {
  const share = paceShare({
    plan,
    at: now,
    until: resetAt
  });
  const isLighter = share < 1 - NOTABLE_PACE_CHANGE;
  const ahead = runs(plan).filter(run => run.end > now && run.start < resetAt);
  const current = ahead.find(run => run.start <= now);
  if (isLighter && current !== undefined) {
    const until = spokenTime({
      time: current.end,
      now
    });
    return isCalendarAbsence(current)
      ? `Spreading work over your event until ${until}`
      : `Spreading work: you're usually away until ${until}`;
  }

  const [biggest] = ahead.filter(run => run.start > now).sort((first, second) => second.weighed - first.weighed);
  const isBorrowing = share > 1 + NOTABLE_PACE_CHANGE && biggest !== undefined;
  if (!isBorrowing) {
    return null;
  }

  const when = fromWhen({
    time: biggest.start,
    now
  });
  return isCalendarAbsence(biggest)
    ? `Using more now: you're away ${when}`
    : `Using more now: you're usually away ${when}`;
}

/** A reading with each weekly window carrying its multiplier, for pacing. */
export function withPresenceBoost({
  account,
  boostPercentage,
  readingOf
}: {
  account: AccountUsage;
  boostPercentage: number;
  readingOf: (windowKey: string) => PresenceReading | null;
}) {
  return {
    ...account,
    windows: account.windows.map(window =>
      window.kind === "weekly"
        ? {
            ...window,
            presenceMultiplier: presenceMultiplier({
              reading: readingOf(window.key),
              boostPercentage
            })
          }
        : window
    )
  };
}

/** Whether the pace is too high for the boost. Past even the boosted allowance
 *  the window goes back to the ordinary even spread, and stays there until the
 *  pace fits the unboosted one again - the gap between those two edges is what
 *  keeps it from flapping. */
export function isPaceTooHigh({
  hasBeenTooHigh,
  rate,
  allowance,
  reading,
  boostPercentage
}: {
  hasBeenTooHigh: boolean;
  rate: number;
  /** What the window may spend without the boost, in the rate's units. */
  allowance: number;
  reading: PresenceReading;
  boostPercentage: number;
}) {
  if (reading.isPresent === null) {
    return false;
  }

  const boosted = presenceMultiplier({
    reading: {
      ...reading,
      isPresent: false
    },
    boostPercentage
  });
  return rate > (hasBeenTooHigh ? allowance : allowance * boosted);
}

const BARRED_REASONS: Record<BoostBar, string> = {
  [BoostBar.LAST_STRETCH]: "Close to the reset",
  [BoostBar.RATIONED]: "This week is down to its last percent",
  [BoostBar.HEADROOM]: "Past your weekly target"
};

/** What the pacing card says the boost is doing right now. A percentage shows
 *  only while one really applies. */
export function presenceStatus({
  reading,
  effect,
  isTooHigh = false,
  absence = null
}: {
  reading: PresenceReading | null;
  /** What the multiplier does to the weekly window (`presenceEffect`). */
  effect: ReturnType<typeof presenceEffect> | null;
  isTooHigh?: boolean;
  /** What the calendar's absences are doing (`absenceStatus`). */
  absence?: string | null;
}) {
  if (absence !== null) {
    return absence;
  }

  if (reading === null || effect === null) {
    return "No weekly limit read yet";
  }

  const { distrust } = reading;
  const isUnused = reading.isPresent === null && distrust !== null;
  if (isUnused) {
    return `${FALLBACK_REASONS[distrust]}, so pacing runs as usual`;
  }

  if (isTooHigh) {
    return "Your pace is too high for the boost, so pacing runs as usual";
  }

  if (effect.bar !== null) {
    return `${BARRED_REASONS[effect.bar]}, so pacing runs as usual`;
  }

  const percentage = Math.round(Math.abs(effect.multiplier - 1) * FULL_PERCENTAGE);
  if (percentage === 0) {
    return "No pace change right now";
  }

  const change = formatPercent(percentage);
  return reading.isPresent ? `You're here: ${change} slower` : `You're away: +${change} pace`;
}
