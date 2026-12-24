// An account round on pace: once every session has room again, each subagent
// hold eases and the lightest stepped-down session climbs back.

import { lightestToRestore } from "@/lib/usage/pacing/engine/round/load-shedding";
import { stepsOf, totalLoad } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import type { AccountInputs, AccountPlan } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import { easedSubagentStep } from "@/lib/usage/pacing/engine/steps/subagent-steps";

/** An account on pace: once every session working on it has room, each hold
 *  eases and the lightest stepped-down session climbs back. */
export function easeAccount({ sessions, steps }: AccountInputs) {
  const hasRoom = sessions.every(session => session.hasRoom || session.isResting);
  const restoring = lightestToRestore(
    sessions
      .filter(session => session.canStepUp)
      .map(session => ({
        id: session.id,
        load: totalLoad(session)
      }))
  );
  return {
    climb: [],
    restore: restoring === null ? [] : [restoring],
    steps: stepsOf({
      sessions: sessions.filter(session => !session.isUnpaced),
      steps,
      stepOf: current => (current === undefined || !hasRoom ? current : easedSubagentStep(current))
    }),
    blocked: new Set<string>(),
    hasStepped: restoring !== null
  } satisfies AccountPlan;
}
