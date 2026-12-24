import { UsageWindowKind } from "@/lib/types/usage";
import { z } from "@/lib/zod";

/** The steps usage pacing climbs, in order, while an agent stays on track to
 *  run out of usage before its window resets (lib/usage/pacing/engine/steps/pacing-policy). */
export const PacingStep = z.enum(["effort", "model", "rest", "stop"]);

export type PacingStep = z.infer<typeof PacingStep>;

/** The usage windows pacing watches. */
export const PacedWindowKind = UsageWindowKind.extract(["session", "weekly"]);

export type PacedWindowKind = z.infer<typeof PacedWindowKind>;

const HOUR_MS = 60 * 60_000;
const DAY_HOURS = 24;
const WEEK_DAYS = 7;
/** How many hours a session window runs, start to reset. */
export const SESSION_WINDOW_HOURS = 5;
/** How long each paced window runs, start to reset: the one home of both
 *  lengths, read by the pacing engine, the weekly target and the meter. */
export const PACED_WINDOW_MS: Record<PacedWindowKind, number> = {
  [PacedWindowKind.enum.session]: SESSION_WINDOW_HOURS * HOUR_MS,
  [PacedWindowKind.enum.weekly]: WEEK_DAYS * DAY_HOURS * HOUR_MS
};

/** One running subagent's pacing step, as the agent's hook reads it
 *  (agents/running_model/pacing_control): held before each tool call, or told
 *  to finish now. */
export const SubagentStepKind = z.enum(["gate", "wrapUp"]);

export const SubagentStep = z.discriminatedUnion("step", [
  z.object({
    step: z.literal(SubagentStepKind.enum.gate),
    holdSeconds: z.number().int().positive()
  }),
  z.object({ step: z.literal(SubagentStepKind.enum.wrapUp) })
]);

export type SubagentStep = z.infer<typeof SubagentStep>;

/** The account-wide pacing round's part of one session's pacing control. */
const PacingThrottle = z.object({
  isBlockingSpawns: z.boolean(),
  subagents: z.record(z.string(), SubagentStep)
});

export type PacingThrottle = z.infer<typeof PacingThrottle>;

/** The parts of a session's pacing control, each written by its own owner. */
export const PacingControlPartKind = z.enum(["cap", "stop", "rest", "throttle"]);

/** When a rest ends (epoch ms) - the hook holds the session's tool calls until
 *  then; null lifts the rest. */
const PacingRestUntil = z.number().int().nonnegative().nullable();

export type PacingRestUntil = z.infer<typeof PacingRestUntil>;
