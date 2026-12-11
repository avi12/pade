// What a short machine asks of the agents running on it - pure, so every rule
// is tested on its own (lib/stores/system/resourceHeadroom feeds it the live
// readings and sends what it decides).
//
// The user keeps a share of memory and of CPU free (the headroom). While less
// than that is free, every agent running several subagents at once is asked to
// run fewer, so the work goes on, only narrower:
//
//     shed = how far below the headroom the machine is, as a share of it
//
// bounded so a small dip asks for a little and a deep one never for all. The
// ask is kept until the machine has had room again for a while.

import type { HeadroomResource } from "@/lib/types/system-load";

/** A reading must stay on the far side of the line this many samples in a row
 *  to turn the shortage on or off, so a spike never asks anything of an agent. */
export const SUSTAINED_SAMPLES = 3;
/** Once short, the machine must be this many points past the headroom to be
 *  well again - the way back is longer than the way in. */
const RECOVERY_MARGIN = 5;
/** The share of subagents one ask takes away, at the least and at the most. */
const MINIMUM_SHED = 0.25;
const MAXIMUM_SHED = 0.75;

export interface Pressure {
  isShort: boolean;
  /** How many samples in a row have been on the other side of the line. */
  streak: number;
}

export const NO_PRESSURE: Pressure = {
  isShort: false,
  streak: 0
};

/** Whether the machine is short after one more reading - unchanged until a
 *  reading holds the other side of the line for `SUSTAINED_SAMPLES`. With no
 *  headroom set or no reading there is no shortage. */
export function nextPressure({
  previous,
  freePercent,
  headroom
}: {
  previous: Pressure;
  /** The share free now, or null before the first reading. */
  freePercent: number | null;
  /** The share to keep free, or null for no limit. */
  headroom: number | null;
}) {
  if (headroom === null || freePercent === null) {
    return NO_PRESSURE;
  }

  const isCrossing = previous.isShort ? freePercent >= headroom + RECOVERY_MARGIN : freePercent < headroom;
  if (!isCrossing) {
    return {
      isShort: previous.isShort,
      streak: 0
    };
  }

  const streak = previous.streak + 1;
  if (streak < SUSTAINED_SAMPLES) {
    return {
      isShort: previous.isShort,
      streak
    };
  }

  return {
    isShort: !previous.isShort,
    streak: 0
  };
}

/** The share of subagents to ask away while `freePercent` is under `headroom`. */
export function shedShare({ freePercent, headroom }: { freePercent: number; headroom: number }) {
  const belowHeadroom = (headroom - freePercent) / headroom;
  return Math.min(MAXIMUM_SHED, Math.max(MINIMUM_SHED, belowHeadroom));
}

/** How many subagents each of `sessions` may run, for those running more than
 *  their share of what the machine can carry - the total less `shed`, split in
 *  proportion, and never under one each. */
export function subagentLimits({
  sessions,
  shed
}: {
  sessions: readonly {
    id: string;
    subagents: number;
  }[];
  shed: number;
}) {
  const total = sessions.reduce((sum, session) => sum + session.subagents, 0);
  const allowedTotal = Math.ceil(total * (1 - shed));
  const limits = new Map<string, number>();
  for (const session of sessions) {
    const share = Math.max(1, Math.floor((session.subagents * allowedTotal) / Math.max(1, total)));
    if (session.subagents > share) {
      limits.set(session.id, share);
    }
  }

  return limits;
}

const RESOURCE_NAMES = {
  memory: "memory",
  cpu: "CPU"
} as const satisfies Record<HeadroomResource, string>;

/** What an agent is told when its subagents must narrow. */
export function narrowRequest({
  resource,
  freePercent,
  limit
}: {
  resource: HeadroomResource;
  freePercent: number;
  limit: number;
}) {
  const left = Math.round(freePercent);
  const plural = limit === 1 ? "" : "s";
  return `PADE: this computer is short on ${RESOURCE_NAMES[resource]} (${left}% free). Keep working, but run at most ${limit} subagent${plural} at once: let the ones running finish before starting more`;
}

/** What an agent is told once the machine has room again. */
export const ROOM_AGAIN_REQUEST =
  "PADE: this computer has room again. You may run as many subagents at once as the work calls for";

/** What usage pacing already holds back on one session. */
export interface PacingHold {
  /** Pacing stopped or rests the session. */
  isStopped: boolean;
  /** Pacing lets the session start no new subagents. */
  isBlockingSpawns: boolean;
  /** Subagents pacing told to finish up. */
  wrappingUp: number;
}

/** Whether pacing leads on a session: one it stopped is not typed into (that
 *  would wake it), and one it keeps from starting subagents is already narrowing. */
export function isPacingLeading(hold: PacingHold) {
  return hold.isStopped || hold.isBlockingSpawns;
}

/** Claude's status row lists the lead agent beside its subagents. */
const LEAD_AGENT_ROWS = 1;

/** The subagents that count against a session's share: the agents its status
 *  row lists, less the lead and the ones pacing is already winding down. */
export function subagentsToNarrow({ listed, hold }: { listed: number; hold: PacingHold }) {
  return Math.max(0, listed - LEAD_AGENT_ROWS - hold.wrappingUp);
}
