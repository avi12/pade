// What the pacing card says "Work more while I'm here" is doing right now.
// Pacing itself weighs the forecast (`engine/absence-plan`); only the wording
// here asks where an absence came from.

import { AbsenceSource } from "@/lib/types/absence";
import type { Absence, AbsencePlan } from "@/lib/types/absence";
import { PresenceDistrust } from "@/lib/types/presence";
import type { PresenceReading } from "@/lib/types/presence";
import { paceShare } from "@/lib/usage/pacing/engine/rate/absence-plan";
import { spokenTime } from "@/lib/usage/pacing/engine/steps/pacing-policy";

const DISTRUST_REASONS: Record<PresenceDistrust, string> = {
  [PresenceDistrust.enum.notRegistered]: "Windows won't report whether you're here",
  [PresenceDistrust.enum.noSignal]: "Windows hasn't said whether you're here yet",
  [PresenceDistrust.enum.neverAway]: "Windows can't tell when you're away",
  [PresenceDistrust.enum.contradicted]: "Windows said you were away while you were typing"
};

/** A pace this close to the even one is not worth a line. */
const NOTABLE_PACE_CHANGE = 0.01;

/** The absences of one source that follow on from each other, as one. */
function runs(plan: AbsencePlan) {
  /** Each run, with its length counted by how much it is believed. */
  const merged: (Pick<Absence, "start" | "end" | "source"> & Record<"weighed", number>)[] = [];
  for (const absence of plan) {
    const last = merged.at(-1);
    const weighed = (absence.end - absence.start) * absence.confidence;
    const isFollowingOn = last !== undefined && last.source === absence.source && last.end >= absence.start;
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

function spreadingLine({ source, until }: { source: Absence["source"]; until: string }) {
  if (source === AbsenceSource.enum.calendar) {
    return `Spreading work over your event until ${until}`;
  }

  if (source === AbsenceSource.enum.live) {
    return "Spreading work while you're away";
  }

  return `Spreading work: you're usually away until ${until}`;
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
    return spreadingLine({
      source: current.source,
      until: spokenTime({
        time: current.end,
        now
      })
    });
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
  return biggest.source === AbsenceSource.enum.calendar
    ? `Using more now: you're away ${when}`
    : `Using more now: you're usually away ${when}`;
}

/** The card's one line under the switch. */
export function presenceStatus({
  reading,
  absence
}: {
  reading: PresenceReading | null;
  /** What the forecast is doing (`absenceStatus`). */
  absence: string | null;
}) {
  if (reading === null) {
    return "No weekly limit read yet";
  }

  if (absence !== null) {
    return absence;
  }

  const { distrust } = reading;
  return distrust === null ? "Pacing evenly right now" : `${DISTRUST_REASONS[distrust]}, so it isn't used`;
}
