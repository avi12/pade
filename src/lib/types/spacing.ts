// Apart from `types/pacing`, which reads `types/usage`: a window carries one
// of these.

import { z } from "@/lib/zod";

/** The straight line one window spends along over a calendar event
 *  (lib/usage/pacing/engine/event-spacing). Times in epoch milliseconds. */
export const SpacingPlan = z.object({
  eventEnd: z.number(),
  plannedAt: z.number(),
  /** The event's end, or the window's reset when that comes first. */
  endsAt: z.number(),
  usedAtPlan: z.number(),
  /** What the window may spend from `plannedAt` to `endsAt`, in percent. */
  amount: z.number().nonnegative(),
  /** The slope the line was first drawn at, in percent per millisecond, which
   *  catching up is measured against however often it is redrawn. */
  evenRate: z.number().nonnegative(),
  resetsAt: z.string().nullish()
});

export type SpacingPlan = z.infer<typeof SpacingPlan>;
