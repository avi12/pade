// What the backend says about the user being at the computer
// (src-tauri/src/presence).

import { BusyStretch } from "@/lib/types/calendar";
import { z } from "@/lib/zod";

export const PresenceSignal = z.enum(["trusted", "fallback"]);

/** Why Windows' verdict is not believed right now. */
export const PresenceDistrust = z.enum(["notRegistered", "noSignal", "neverAway", "contradicted"]);

export type PresenceDistrust = z.infer<typeof PresenceDistrust>;

export const PresenceReading = z.discriminatedUnion("signal", [
  z.object({
    signal: z.literal(PresenceSignal.enum.trusted),
    isPresent: z.boolean(),
    /** The share of the time until the asked reset the user is expected here. */
    expectedShare: z.number().min(0).max(1),
    /** The calendar event under way, overlapping and adjacent ones as one. */
    event: BusyStretch.nullable()
  }),
  z.object({
    signal: z.literal(PresenceSignal.enum.fallback),
    reason: PresenceDistrust
  })
]);

export type PresenceReading = z.infer<typeof PresenceReading>;
