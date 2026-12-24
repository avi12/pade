// An account round over pace whose shed is not measured yet: the gentlest move
// that still acts, on the largest load only.

import type { SessionReport } from "@/lib/usage/pacing/engine/round/account-round-messages";
import { hasStepLeft } from "@/lib/usage/pacing/engine/round/load-shedding";
import { isStaleAfterStep, stepsOf, subagentsOf, totalLoad } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import type { AccountInputs, AccountPlan } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import { subagentStepFor } from "@/lib/usage/pacing/engine/steps/subagent-steps";

/** The session with the largest load a round can still step. */
function largestSteppable({ sessions, steppedAt }: AccountInputs) {
  let largest: SessionReport | undefined;
  for (const session of sessions) {
    const isSteppable =
      session.overPace !== null &&
      !isStaleAfterStep({
        session,
        steppedAt
      });
    const isLarger = largest === undefined || totalLoad(session) > totalLoad(largest);
    if (isSteppable && isLarger) {
      largest = session;
    }
  }

  return largest;
}

/** The shed is unknown: the gentlest move that still acts, on the largest load
 *  only - its own step if it has one, else the shortest hold on its largest
 *  unheld subagent, else its next step. */
export function nudgeLargest(inputs: AccountInputs) {
  const kept = stepsOf({
    sessions: inputs.sessions,
    steps: inputs.steps,
    stepOf: current => current
  });
  const idle: AccountPlan = {
    climb: [],
    restore: [],
    steps: kept,
    blocked: new Set(),
    hasStepped: false
  };
  const largest = largestSteppable(inputs);
  const overPace = largest?.overPace ?? null;
  if (largest === undefined || overPace === null) {
    return idle;
  }

  const hasOwnStep = hasStepLeft(overPace);
  const unheld = subagentsOf([largest])
    .filter(subagent => inputs.steps[subagent.key] === undefined)
    .toSorted((first, second) => second.load - first.load)
    .at(0);
  const hold = subagentStepFor({
    current: undefined,
    shed: null
  });
  if (!hasOwnStep && unheld !== undefined && hold !== undefined) {
    return {
      ...idle,
      steps: {
        ...kept,
        [unheld.key]: hold
      },
      hasStepped: true
    };
  }

  return {
    ...idle,
    climb: [
      {
        sessionId: largest.id,
        keep: null
      }
    ],
    hasStepped: true
  };
}
