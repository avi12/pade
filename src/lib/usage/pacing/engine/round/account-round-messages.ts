// The messages the windows pass each other in an account-wide pacing round: the
// reports they send, the plan the leader broadcasts and the parse of both.

import { SubagentStep } from "@/lib/types/pacing";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

/** The channel the windows share the round on (they share an origin). */
export const PACING_CHANNEL = "pade.usage-pacing";

export const SubagentReport = z.object({
  /** The agent's own subagent id, as its hooks report its tool calls. */
  id: NonEmptyText,
  description: z.string().nullable(),
  /** What it spends while unthrottled, on the sessions' scale. */
  load: z.number().nonnegative()
});

const SessionReport = z.object({
  id: NonEmptyText,
  /** The tab's name, for the usage panel's list. */
  name: z.string(),
  accountKey: z.string(),
  command: z.string(),
  conversationId: z.string().nullable(),
  /** When its window measured it. */
  reportedAt: z.number(),
  /** What it spends while unthrottled, its running subagents excluded. */
  load: z.number().nonnegative(),
  /** Resting now: it counts toward the level, and nothing more is asked. */
  isResting: z.boolean(),
  /** Nothing paces it: its week is about to reset or has just done so, and no
   *  other window holds it. Whatever its subagents were held to is lifted. */
  isUnpaced: z.boolean(),
  /** Left alone by pacing: nothing is asked of it, and what it spends comes off
   *  before the others share. */
  isExempt: z.boolean().optional(),
  /** Over pace: what the account must shed (null while unmeasured), what an
   *  effort or model step would save of its own load (0 when it has none),
   *  when its last rest ended, and whether what is left of the window can't
   *  hold one stretch of work. */
  overPace: z
    .object({
      shed: z.number().nullable(),
      effortSaving: z.number().min(0).max(1),
      modelSaving: z.number().min(0).max(1),
      restEndedAt: z.number().nullable(),
      isShortOfStretch: z.boolean()
    })
    .nullable(),
  /** Stepped down, with room to step back up. */
  canStepUp: z.boolean(),
  /** On pace with room to spare. */
  hasRoom: z.boolean(),
  subagents: z.array(SubagentReport)
});
export type SessionReport = z.infer<typeof SessionReport>;

const WindowReport = z.object({
  label: NonEmptyText,
  at: z.number(),
  sessions: z.array(SessionReport)
});
export type WindowReport = z.infer<typeof WindowReport>;

/** The round's subagent steps by `subagentKey` - its memory, kept where every
 *  window reads it, so a new leader takes over where the last one stopped. */
export const SubagentSteps = z.record(z.string(), SubagentStep);
export type SubagentSteps = z.infer<typeof SubagentSteps>;

/** One session's throttle as the round set it, with what the usage panel
 *  names it by. */
const ThrottledSession = z.object({
  sessionId: z.string(),
  /** The window that holds the session, for bringing it forward. */
  windowLabel: z.string(),
  name: z.string(),
  isBlockingSpawns: z.boolean(),
  subagents: z.array(
    z.object({
      id: z.string(),
      description: z.string().nullable(),
      step: SubagentStep
    })
  )
});
export type ThrottledSession = z.infer<typeof ThrottledSession>;

const RoundPlan = z.object({
  leader: z.string(),
  at: z.number(),
  /** Sessions to take their next step, each in its own window, with the share
   *  of its spend each keeps (null while unknown). */
  climb: z.array(
    z.object({
      sessionId: z.string(),
      keep: z.number().min(0).max(1).nullable(),
      /** The exempt sessions leave nothing: rest now, owing no work stretch. */
      isCrowdedOut: z.boolean().optional()
    })
  ),
  /** Stepped-down sessions to step back up. */
  restore: z.array(z.string()),
  /** Accounts a step went to: every window starts their burn rate over. */
  steppedAccounts: z.array(z.string()),
  /** Every reported session, throttled or not - an empty throttle lifts it. */
  throttles: z.array(ThrottledSession)
});
export type RoundPlan = z.infer<typeof RoundPlan>;

export const PacingMessageKind = z.enum(["report", "plan", "gone"]);
const PacingMessage = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal(PacingMessageKind.enum.report),
    report: WindowReport
  }),
  z.object({
    kind: z.literal(PacingMessageKind.enum.plan),
    plan: RoundPlan
  }),
  z.object({
    kind: z.literal(PacingMessageKind.enum.gone),
    label: z.string()
  })
]);
export type PacingMessage = z.infer<typeof PacingMessage>;

/** Another window's message is a trust boundary like any other. */
export function parsePacingMessage(raw: unknown) {
  return PacingMessage.safeParse(raw);
}
