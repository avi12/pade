// What this window's sessions spend, for usage pacing: each one's load now (what
// the burn rate is calibrated against) and its demand - what it spends while
// unthrottled (lib/usage/pacing/session-control/load/demand), which the account-wide
// level is shared out by. Measured off the agents' transcripts where they keep
// any, else estimated (lib/usage/pacing/engine/round/load-shedding).

import { SvelteMap } from "svelte/reactivity";

import { backgroundAgentCount } from "@/lib/stores/agent/agentActivity.svelte";
import { sessionModel } from "@/lib/stores/agent/context.svelte";
import { throttledSessions } from "@/lib/stores/usage/pacingControl.svelte";
import type { AgentSession } from "@/lib/types/agent";
import { SubagentStepKind } from "@/lib/types/pacing";
import { costWeight, measuredPerEstimated, sessionLoad } from "@/lib/usage/pacing/engine/round/load-shedding";
import { MEASURED_BURN_WINDOW_MS } from "@/lib/usage/pacing/session-control/load/burn-split";
import { demandFrom, loadAfterRest, totalDemand } from "@/lib/usage/pacing/session-control/load/demand";
import type { Demand, Rest } from "@/lib/usage/pacing/session-control/load/demand";
import { measuredBurn } from "@/lib/usage/pacing/session-control/load/measured-burn";

/** How much of the recent time each session spent working, 0 to 1. */
const workingShares = new SvelteMap<string, number>();
/** Each session's ended rests still inside the measured window. */
const pastRests = new SvelteMap<string, Rest[]>();
/** Each working session's measured burn this scan, in priced tokens per minute.
 *  A session missing here has its load estimated. */
const measuredLoads = new SvelteMap<string, number>();
/** Each measured session's latest demand, kept through its rests. */
const demands = new SvelteMap<string, Demand>();

/** Note a rest or stop that just ended, begun at `from`. */
export function noteRestEnded({ id, from }: { id: string; from: number }) {
  const now = Date.now();
  const recent = (pastRests.get(id) ?? []).filter(rest => (rest.until ?? now) > now - MEASURED_BURN_WINDOW_MS);
  pastRests.set(id, [
    ...recent,
    {
      from,
      until: now
    }
  ]);
}

export function forgetLoads(id: string) {
  workingShares.delete(id);
  pastRests.delete(id);
  measuredLoads.delete(id);
  demands.delete(id);
}

/** Each of a session's held subagents' hold, in seconds, by its id. */
function holdsOf(sessionId: string) {
  const subagents = throttledSessions().find(throttle => throttle.sessionId === sessionId)?.subagents ?? [];
  return new Map(
    subagents.flatMap(({ id, step }) =>
      step.step === SubagentStepKind.enum.gate ? [[id, step.holdSeconds] as const] : []
    )
  );
}

export function createPacingLoads({
  isWorking,
  restingSince
}: {
  isWorking: (id: string) => boolean;
  /** When the rest or stop pacing holds the session in began, null when none. */
  restingSince: (id: string) => number | null;
}) {
  /** What one unit of estimated load measures as this scan. */
  let estimateScale = 1;

  // What a session is estimated to spend: what it runs, how much of the recent
  // time it worked, and the subagents it runs now.
  function estimatedLoad(session: AgentSession) {
    const running = sessionModel(session.id);
    return sessionLoad({
      cost: costWeight({
        model: running?.id,
        effort: running?.effort ?? undefined
      }),
      workingShare: workingShares.get(session.id) ?? 1,
      subagents: backgroundAgentCount(session.id)
    });
  }

  // What the session and its subagents measurably burned lately, or - with
  // nothing measured - its estimate, put on the measured sessions' scale; at
  // least its demand right after a rest (`loadAfterRest`).
  function loadOf(session: AgentSession) {
    const load = measuredLoads.get(session.id) ?? estimatedLoad(session) * estimateScale;
    if (restingSince(session.id) !== null) {
      return load;
    }

    return loadAfterRest({
      load,
      demand: demands.get(session.id),
      rests: pastRests.get(session.id) ?? [],
      now: Date.now()
    });
  }

  function restsOf(id: string) {
    const ended = pastRests.get(id) ?? [];
    const from = restingSince(id);
    return from === null
      ? ended
      : [
          ...ended,
          {
            from,
            until: null
          }
        ];
  }

  return {
    loadOf,
    /** The session's demand: its own and each running subagent's. A resting
     *  one's stands as one, its subagents resting with it. */
    demandOf(session: AgentSession) {
      const isResting = restingSince(session.id) !== null;
      const isSpending = isResting || isWorking(session.id);
      const known = isSpending ? demands.get(session.id) : undefined;
      if (known === undefined) {
        return {
          own: loadOf(session),
          subagents: []
        };
      }

      return isResting
        ? {
            own: totalDemand(known),
            subagents: []
          }
        : known;
    },
    workingShare: (id: string) => workingShares.get(id) ?? 0,
    /** Move each session's share of working time toward now - not while pacing
     *  rests it, which says nothing of what it would spend. */
    trackWorking({ sessions, smoothing }: { sessions: readonly AgentSession[]; smoothing: number }) {
      for (const session of sessions) {
        if (restingSince(session.id) !== null) {
          continue;
        }

        const sample = isWorking(session.id) ? 1 : 0;
        const previous = workingShares.get(session.id) ?? sample;
        workingShares.set(session.id, previous + smoothing * (sample - previous));
      }
    },
    /** Measure each given session's burn - all at once, off the agents'
     *  transcripts - and rescale the estimates of the rest onto it. A session
     *  nothing was measured for keeps its estimate (`measuredBurn` never
     *  rejects). */
    async measure({ sessions, now }: { sessions: readonly AgentSession[]; now: number }) {
      const readings = await Promise.all(
        sessions.map(async session => ({
          session,
          measured: await measuredBurn({
            session,
            now
          })
        }))
      );
      measuredLoads.clear();
      const scales: {
        measured: number;
        estimated: number;
      }[] = [];
      for (const { session, measured } of readings) {
        const demand = demandFrom({
          measured,
          rests: restsOf(session.id),
          holds: holdsOf(session.id),
          remembered: demands.get(session.id),
          now
        });
        if (demand === null) {
          demands.delete(session.id);
        } else {
          demands.set(session.id, demand);
        }

        if (measured === null) {
          continue;
        }

        measuredLoads.set(session.id, measured.total);
        scales.push({
          measured: measured.total,
          estimated: estimatedLoad(session)
        });
      }

      estimateScale = measuredPerEstimated(scales);
    }
  };
}
