// A paused session as the pacing loop remembers it across a reload.

import { PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage } from "@/lib/types/usage";
import { confidenceAt } from "@/lib/usage/pacing/engine/rate/absence-plan";
import { PacePhase } from "@/lib/usage/pacing/shadow-report/pacing-report";
import { z } from "@/lib/zod";

/** One paused session, as remembered across a reload of its window. */
const PaceState = z.object({
  phase: PacePhase,
  windowKind: PacedWindowKind,
  utilization: z.number(),
  /** When PADE asked the session to stop. */
  pausedAt: z.number(),
  /** When its runway reaches the reset again. */
  readyAt: z.number(),
  /** When its window resets and it continues on its own. */
  continueAt: z.number(),
  /** Pacing stopped work the agent was running, so it is told to continue
   *  afterwards. An agent that was already idle is only held - a "continue"
   *  would start a turn nobody asked for. */
  hasStoppedWork: z.boolean().default(true),
  /** Each holding window's burn rate when it last held the session, by window
   *  key - a paused session burns nothing, so its readiness is judged against
   *  the pace it was working at. */
  rates: z.record(z.string(), z.number()).default({}),
  /** A resting session's rest ends here and it continues on its own; null for
   *  a stopped one. Planned when PADE asks it to stop, and set again from
   *  `restMs` once it has - its step can outlast the whole rest. */
  restUntil: z.number().nullable().default(null),
  /** How long a resting session rests, counted from when it actually stops. */
  restMs: z.number().nullable().default(null),
  /** The rest is held, not stopped: the agent's hook holds each tool call until
   *  `restUntil`, so the session stays "working" while blocked inside one and
   *  nothing is stopped or continued. */
  isHeld: z.boolean().default(false),
  /** The session had subagents running when it was paused. Noted then, since
   *  held ones write nothing that would show them later. */
  hasSubagents: z.boolean().default(false),
  /** Pacing ended the main turn, so it is owed a carry-on afterwards. */
  isInterrupted: z.boolean().default(false),
  /** A rest planned while an absence was foretold: once none is, the user
   *  back or the forecast changed, the session goes on at once. */
  isAbsenceRest: z.boolean().default(false)
});
export type PaceState = z.infer<typeof PaceState>;

export const PacedSessions = z.record(z.string(), PaceState);

/** Whether any window has the user foretold away at `now`. */
export function isForetoldAway({ account, now }: { account: AccountUsage; now: number }) {
  return account.windows.some(
    window =>
      confidenceAt({
        plan: window.absences,
        at: now
      }) > 0
  );
}
