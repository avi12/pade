// Apart from `types/pacing`, which reads `types/usage`: a window carries one
// of these.

import { z } from "@/lib/zod";

/** Which source foretold an absence - for the card's wording only. */
export const AbsenceSource = z.enum(["calendar", "habit", "windowsHistory", "live"]);

/** A stretch the user is expected away, in epoch milliseconds. */
const Absence = z.object({
  start: z.number(),
  end: z.number(),
  /** How much it is believed. */
  confidence: z.number().min(0).max(1),
  source: AbsenceSource
});

export type Absence = z.infer<typeof Absence>;

/** What is foretold of a window's time ahead, whatever sources there are: in
 *  order, none overlapping (lib/usage/pacing/engine/rate/absence-plan). */
export const AbsencePlan = z.array(Absence);

export type AbsencePlan = z.infer<typeof AbsencePlan>;
