// An account round over pace with a known shed: every session may spend up to
// the same level, each one above it sheds its own share, and as many rest-due
// sessions as the budget pays for keep working.

import type { RoundPlan, SessionReport, SubagentSteps } from "@/lib/usage/pacing/engine/round/account-round-messages";
import { remainderKeep } from "@/lib/usage/pacing/engine/round/continued-charge";
import { hasStepLeft, isBetweenRests, shedFraction } from "@/lib/usage/pacing/engine/round/load-shedding";
import { isStaleAfterStep, loadOfAll, stepsOf, totalLoad } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import type { AccountInputs, AccountPlan } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import { keepShares } from "@/lib/usage/pacing/engine/round/water-level";
import { isBlockingSpawns, isHarderStep, subagentStepFor } from "@/lib/usage/pacing/engine/steps/subagent-steps";

/** One session's part of an over-pace round, by the share it keeps: whether it
 *  climbs, the steps its subagents run under, and whether it may spawn. */
function paceSession({
  session,
  keep,
  steps,
  steppedAt,
  now,
  isCrowdedOut
}: Omit<AccountInputs, "sessions"> & {
  session: SessionReport;
  keep: number;
  isCrowdedOut: boolean;
}) {
  const shed = shedFraction(keep) ?? 0;
  const { overPace } = session;
  // An effort or model step while it still has one, else it rests. A session
  // its window didn't judge over pace takes neither, and is reached through its
  // subagents.
  const isResting = overPace !== null && !hasStepLeft(overPace);
  const isWaitingToRest =
    isResting &&
    !isCrowdedOut &&
    !overPace.isShortOfStretch &&
    isBetweenRests({
      restEndedAt: overPace.restEndedAt,
      keep,
      now
    });
  const isStale = isStaleAfterStep({
    session,
    steppedAt
  });
  const isClimbing = shed > 0 && overPace !== null && !isStale && !isWaitingToRest;
  return {
    isClimbing,
    isRestDue: isClimbing && isResting,
    // A rest holds the subagents itself: holding them besides would slow them
    // twice over.
    steps: stepsOf({
      sessions: [session],
      steps,
      stepOf: current =>
        subagentStepFor({
          current,
          shed: isResting ? 0 : shed
        })
    }),
    isBlockingSpawns: isBlockingSpawns(shed)
  };
}

/** The sessions to leave running when they would otherwise rest: what the
 *  account may spend, less what the sessions still working spend at their keep
 *  share, buys rest-due sessions lightest first, each at its whole load, while
 *  one more still fits. Nothing is kept when a session pacing leaves alone runs
 *  anyway, or when even the lightest costs more than what is left. */
function sessionsKeptRunning({
  judged,
  hasExempt,
  budget
}: {
  judged: readonly {
    session: SessionReport;
    keep: number;
    paced: {
      isRestDue: boolean;
    };
  }[];
  hasExempt: boolean;
  budget: number;
}) {
  const kept = new Set<string>();
  if (hasExempt) {
    return kept;
  }

  let remaining = budget;
  for (const { session, keep, paced } of judged) {
    if (!paced.isRestDue) {
      remaining -= totalLoad(session) * keep;
    }
  }

  const dueLightestFirst = judged
    .filter(({ paced }) => paced.isRestDue)
    .toSorted((first, second) => totalLoad(first.session) - totalLoad(second.session));
  for (const { session } of dueLightestFirst) {
    const load = totalLoad(session);
    const isAffordable = load <= remaining;
    if (!isAffordable) {
      break;
    }

    kept.add(session.id);
    remaining -= load;
  }

  return kept;
}

/** An account over pace: every session may spend up to the same level, and each
 *  one above it is slowed by its own share. */
export function levelAccount({ shed, ...inputs }: AccountInputs & { shed: number }) {
  const { steps } = inputs;
  const sessions = inputs.sessions.filter(session => !session.isExempt);
  const { keep: share, isCrowdedOut } = remainderKeep({
    shed,
    exemptLoad: loadOfAll(inputs.sessions.filter(session => session.isExempt)),
    otherLoad: loadOfAll(sessions)
  });
  const keeps = keepShares({
    loads: sessions.map(session => totalLoad(session)),
    keep: share
  });
  const judgedSessions: {
    session: SessionReport;
    keep: number;
    paced: ReturnType<typeof paceSession>;
  }[] = [];
  for (const [i, session] of sessions.entries()) {
    if (session.isResting) {
      continue;
    }

    const keep = keeps[i] ?? 1;
    judgedSessions.push({
      session,
      keep,
      paced: paceSession({
        ...inputs,
        session,
        keep,
        isCrowdedOut
      })
    });
  }

  const keptRunning = sessionsKeptRunning({
    judged: judgedSessions,
    hasExempt: sessions.length < inputs.sessions.length,
    budget: share * loadOfAll(sessions)
  });
  const climb: RoundPlan["climb"] = [];
  const blocked = new Set<string>();
  let nextSteps: SubagentSteps = {};
  for (const { session, keep, paced } of judgedSessions) {
    nextSteps = {
      ...nextSteps,
      ...paced.steps
    };

    const isKept = keptRunning.has(session.id);
    if (paced.isClimbing && !isKept) {
      climb.push({
        sessionId: session.id,
        keep,
        ...(isCrowdedOut && {
          isCrowdedOut
        })
      });
    }

    if (paced.isBlockingSpawns && !isKept) {
      blocked.add(session.id);
    }
  }

  const hasHarderHold = Object.entries(nextSteps).some(([key, next]) =>
    isHarderStep({
      current: steps[key],
      next
    })
  );
  return {
    climb,
    restore: [],
    steps: nextSteps,
    blocked,
    hasStepped: climb.length > 0 || hasHarderHold
  } satisfies AccountPlan;
}
