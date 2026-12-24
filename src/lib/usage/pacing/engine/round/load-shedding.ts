// What each session spends of its account, and what slowing one takes - pure,
// so every rule is tested on its own (lib/stores/usage/usagePacing feeds it
// live sessions).
//
// An account's burn rate is one number for everything on it: every session, and
// every subagent those sessions run. Each session's load is what drives its
// spend. Where the agent's own transcripts say what it spent, it is measured:
// the priced tokens it and its subagents burned per minute lately
// (`token-price`, `measured-burn`, `demand`). Otherwise it is estimated:
//
//     load = model price × effort weight × working share × (1 + subagents)
//
// with the model's price the same list-price ratio the measured tokens are
// priced by (Haiku 1, Sonnet 4, Opus 8, Fable 20), and the estimate rescaled
// onto the measured sessions' scale (`measuredPerEstimated`) so both kinds of
// load share one account. What the account may not keep (lib/usage/pacing/
// engine/usage-pace) is shared out evenly (`water-level`): every session may
// spend up to the same level, and each one above it sheds its own share,
//
//     shed = 1 - its keep share
//
// by stepping its effort and then its model down to the cheapest it has, and
// resting only once it is already there - the cheaper choices come first
// because they keep the session working where a rest stops it.

import { effortStep } from "@/lib/model/model-label";
import type { ModelChoice } from "@/lib/types/agent";
import { priceRatio } from "@/lib/usage/pacing/engine/steps/token-price";
import { workRhythm } from "@/lib/usage/pacing/engine/steps/work-rhythm";

/** An effort ladder spans these weights, lowest level to highest - more effort
 *  means more thinking tokens on the same model. */
const LOWEST_EFFORT_WEIGHT = 0.5;
const HIGHEST_EFFORT_WEIGHT = 1.5;
/** A model with no effort, or a level no ladder knows, sits at the middle. */
const MIDDLE_EFFORT_WEIGHT = 1;

/** What a choice costs per working minute, relative to the others. */
export function costWeight({
  model,
  effort,
  ladder = []
}: ModelChoice & {
  ladder?: readonly string[];
}) {
  const tierWeight = priceRatio(model ?? "");
  const place =
    effort === undefined
      ? null
      : effortStep({
          model: model ?? "",
          effort,
          ladder
        });
  if (place === null) {
    return tierWeight * MIDDLE_EFFORT_WEIGHT;
  }

  const height = place.steps > 1 ? (place.step - 1) / (place.steps - 1) : 1;
  return tierWeight * (LOWEST_EFFORT_WEIGHT + height * (HIGHEST_EFFORT_WEIGHT - LOWEST_EFFORT_WEIGHT));
}

/** A session's estimated share-driver of its account's spend. */
export function sessionLoad({
  cost,
  workingShare,
  subagents
}: {
  cost: number;
  /** How much of the recent time it spent working, 0 to 1. */
  workingShare: number;
  /** The subagents it runs right now, each spending on the same account. */
  subagents: number;
}) {
  return cost * workingShare * (1 + subagents);
}

/** How much measured load one unit of estimated load stands for, over the
 *  sessions both measured and estimated - so a session nothing measured yet
 *  joins the measured ones on their scale. 1 while nothing is measured. */
export function measuredPerEstimated(
  sessions: readonly {
    measured: number;
    estimated: number;
  }[]
) {
  let measured = 0;
  let estimated = 0;
  for (const session of sessions) {
    measured += session.measured;
    estimated += session.estimated;
  }

  const isComparable = measured > 0 && estimated > 0;
  return isComparable ? measured / estimated : 1;
}

/** The fraction of its spend to shed to keep the share allowed - null when
 *  nothing has to go. */
export function shedFraction(keep: number) {
  const fraction = 1 - keep;
  return fraction > 0 ? Math.min(1, fraction) : null;
}

/** Whether an effort or model step is worth taking: pacing spends its cheaper
 *  choices before it rests, stepping effort then model down a notch at a time,
 *  so any step that saves something is taken while one is left - however much
 *  of the shed it covers, since even a partial step keeps the session working. */
export function savesLoad(saving: number) {
  return saving > 0;
}

/** Whether a session still has an effort or model step to take before it must
 *  rest - a rest is only for a session already at its cheapest model and lowest
 *  effort, with no step left to save anything. */
export function hasStepLeft({ effortSaving, modelSaving }: { effortSaving: number; modelSaving: number }) {
  return savesLoad(effortSaving) || savesLoad(modelSaving);
}

/** Whether a session's last rest ended too recently for another: a rest right
 *  after one ended would buy a "continue" only to cut off the first thing it
 *  started, so it works its rhythm's stretch (`workRhythm`) first. Idle time
 *  since counts, it spends nothing - and a session that never rested may rest
 *  at once. */
export function isBetweenRests({ restEndedAt, keep, now }: { restEndedAt: number | null; keep: number; now: number }) {
  return restEndedAt !== null && now - restEndedAt < workRhythm(keep).stretch;
}

/** A session that could be given back to, and its load. */
interface RestoreCandidate {
  id: string;
  load: number;
}

/** The session to give back to first: the lightest, which an even level holds
 *  furthest under what it could spend - so the account climbs back as gently as
 *  it came down. */
export function lightestToRestore(candidates: readonly RestoreCandidate[]) {
  let lightest: RestoreCandidate | undefined;
  for (const candidate of candidates) {
    const isLighterCandidate = lightest === undefined || candidate.load < lightest.load;
    if (isLighterCandidate) {
      lightest = candidate;
    }
  }

  return lightest?.id ?? null;
}
