// What the backend says about the user being at the computer
// (src-tauri/src/presence).

import { AbsencePlan } from "@/lib/types/absence";
import { z } from "@/lib/zod";

/** Why Windows' verdict is not believed right now. */
export const PresenceDistrust = z.enum(["notRegistered", "noSignal", "neverAway", "contradicted"]);

export type PresenceDistrust = z.infer<typeof PresenceDistrust>;

export const PresenceReading = z.object({
  /** Null while nothing says whether the user is here. */
  isPresent: z.boolean().nullable(),
  /** Why Windows' signal is not used right now. */
  distrust: PresenceDistrust.nullable(),
  /** The absences foretold up to the asked reset. */
  absences: AbsencePlan
});

export type PresenceReading = z.infer<typeof PresenceReading>;
