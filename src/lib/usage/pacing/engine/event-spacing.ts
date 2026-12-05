// Spreading work over a calendar event - pure. Unlike Windows' idle, an event's
// length is known ahead, so while the user is away in one of at least
// MINIMUM_SPACED_EVENT_MS, what a window may spend over it is spent along a
// straight line instead of whenever the burst allowance lets it:
//
//     line(t)  = amount * (t - planned) / (end - planned)
//     may spend = (amount - spent so far) / time left
//
// at most SPACING_CATCH_UP_LIMIT times the line's own slope, so what went
// unspent is carried over the rest of the event and never burst at its end. The
// line only holds while the spend is ahead of it: a session behind it works, one
// ahead rests until the line has caught up, in the usual rest rhythm.
// `usage-pace` plans the amount and holds the sessions to it with the usual
// rest rhythm.

import { PresenceSignal } from "@/lib/types/presence";
import type { PresenceReading } from "@/lib/types/presence";
import type { SpacingPlan } from "@/lib/types/spacing";
import { isSameReset } from "@/lib/usage/pacing/engine/week-reset";

/** A shorter event is paced as any other time. */
export const MINIMUM_SPACED_EVENT_MS = 30 * 60_000;
/** The fastest an event's unspent share is caught up, against its even slope. */
const SPACING_CATCH_UP_LIMIT = 1.5;

/** The calendar event to spread work over: the one under way, long enough, with
 *  the user away in it. Null otherwise - and once they are back. */
export function spacedEventOf(reading: PresenceReading | null) {
  const isAway = reading?.signal === PresenceSignal.enum.trusted && !reading.isPresent;
  const event = isAway ? reading.event : null;
  const isLongEnough = event !== null && event.end - event.start >= MINIMUM_SPACED_EVENT_MS;
  return isLongEnough ? event : null;
}

/** Whether a plan still stands: its event ends when it did, and its window has
 *  not reset since. */
export function isPlanFor({
  plan,
  eventEnd,
  resetsAt
}: {
  plan: SpacingPlan;
  eventEnd: number;
  resetsAt: string | null | undefined;
}) {
  return (
    plan.eventEnd === eventEnd &&
    isSameReset({
      previous: plan,
      current: {
        resetsAt
      }
    })
  );
}

/** Whether more is spent at `at` than the straight line allows by then. */
export function isAheadOfLine({ plan, used, at }: { plan: SpacingPlan; used: number; at: number }) {
  const elapsedShare = (at - plan.plannedAt) / (plan.endsAt - plan.plannedAt);
  return used - plan.usedAtPlan > plan.amount * elapsedShare;
}

/** What the line lets a window spend at `at`, with `used` spent by then, in
 *  percent per millisecond. Only for a time before the plan ends. */
export function spacedRate({ plan, used, at }: { plan: SpacingPlan; used: number; at: number }) {
  const evenRate = plan.amount / (plan.endsAt - plan.plannedAt);
  const unspent = Math.max(0, plan.amount - Math.max(0, used - plan.usedAtPlan));
  return Math.min(unspent / (plan.endsAt - at), evenRate * SPACING_CATCH_UP_LIMIT);
}
