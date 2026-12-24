// The steps usage pacing takes on one running subagent - pure, so each rule is
// tested on its own (lib/usage/pacing/engine/round/account-round sizes them to what
// the subagent's session must shed). A subagent works inside its parent's turn,
// so the parent's between-turn steps never reach it; the agent's own hook does,
// before every tool call the subagent makes (agents/running_model/
// pacing_control). Its steps, cheapest first:
//
//   gate     - held a few seconds before each of its tool calls. A subagent
//              spends in short cycles of one model reply and one tool call, so
//              a hold of h seconds on a cycle of c cuts its rate by h / (c + h).
//              The hold is sized to the share its session must shed, and
//              follows that share up and down, up to a bound well inside the
//              hook's own timeout.
//   wrap up  - still over at the longest hold, its next tool call is refused
//              with "finish now with what you have and report back", so it
//              returns.
//
// A session shedding NO_SPAWN_SHED or more may not start a subagent at all. A
// session at or under its account's level is not held. As room comes back each
// hold halves, and goes once it is shorter than the shortest; a subagent told
// to wrap up is finishing and is let be.

import { SubagentStepKind } from "@/lib/types/pacing";
import type { SubagentStep } from "@/lib/types/pacing";

/** A subagent's typical cycle of one reply and one tool call, in seconds. */
const TOOL_CYCLE_SECONDS = 20;
/** The shortest hold worth a step, and the longest before wrapping up. */
export const MINIMUM_HOLD_SECONDS = 5;
export const MAXIMUM_HOLD_SECONDS = 45;
/** Easing divides a hold by this. */
const HOLD_EASING = 2;
/** From this share of its spend to shed, a session starts no new subagents. */
export const NO_SPAWN_SHED = 0.3;

/** The share of a subagent's unheld rate a hold of `holdSeconds` saves. */
export function holdSaving(holdSeconds: number) {
  return holdSeconds / (TOOL_CYCLE_SECONDS + holdSeconds);
}

/** The hold that saves `fraction` of a subagent's rate, within the bounds. */
export function holdForSaving(fraction: number) {
  const isBeyondReach = fraction >= 1;
  const exact = isBeyondReach ? MAXIMUM_HOLD_SECONDS : (TOOL_CYCLE_SECONDS * fraction) / (1 - fraction);
  return Math.min(MAXIMUM_HOLD_SECONDS, Math.max(MINIMUM_HOLD_SECONDS, Math.round(exact)));
}

/** Whether a session sheds so much it starts no new subagents - not while its
 *  shed is unknown. */
export function isBlockingSpawns(shed: number | null) {
  return shed !== null && shed >= NO_SPAWN_SHED;
}

/** The step a subagent runs under while its session sheds `shed` of its spend
 *  (0 for a session at or under the level, null while unknown), given the one it
 *  runs under now - undefined for none. A wrap-up stands. With the shed
 *  unknown, a subagent not yet held gets the shortest hold. */
export function subagentStepFor({ current, shed }: { current: SubagentStep | undefined; shed: number | null }) {
  if (current?.step === SubagentStepKind.enum.wrapUp) {
    return current;
  }

  if (shed === null) {
    return current ?? gate(MINIMUM_HOLD_SECONDS);
  }

  if (shed <= 0) {
    return undefined;
  }

  const isBeyondLongestHold =
    current !== undefined && current.holdSeconds >= MAXIMUM_HOLD_SECONDS && shed > holdSaving(MAXIMUM_HOLD_SECONDS);
  return isBeyondLongestHold ? { step: SubagentStepKind.enum.wrapUp } : gate(holdForSaving(shed));
}

/** Whether `next` slows a subagent more than `current` does. */
export function isHarderStep({ current, next }: { current: SubagentStep | undefined; next: SubagentStep | undefined }) {
  return holdOf(next) > holdOf(current);
}

function holdOf(step: SubagentStep | undefined) {
  if (step === undefined) {
    return 0;
  }

  return step.step === SubagentStepKind.enum.gate ? step.holdSeconds : Number.POSITIVE_INFINITY;
}

/** A subagent's step once its account has room again: a hold halves, and goes
 *  once it falls under the shortest; a wrap-up stays, the subagent finishing. */
export function easedSubagentStep(current: SubagentStep) {
  if (current.step === SubagentStepKind.enum.wrapUp) {
    return current;
  }

  const holdSeconds = Math.floor(current.holdSeconds / HOLD_EASING);
  return holdSeconds < MINIMUM_HOLD_SECONDS ? null : gate(holdSeconds);
}

function gate(holdSeconds: number) {
  return {
    step: SubagentStepKind.enum.gate,
    holdSeconds
  } satisfies SubagentStep;
}
