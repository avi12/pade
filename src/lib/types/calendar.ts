// Where the optional Google Calendar connection stands
// (src-tauri/src/calendar).

import { z } from "@/lib/zod";

export const CalendarState = z.enum([
  "disconnected",
  "unconfigured",
  "connecting",
  "reading",
  "connected",
  "unavailable"
]);

/** Why Google could not be read. */
export const CalendarProblem = z.enum(["offline", "expired", "rateLimited", "refused", "failed"]);

export type CalendarProblem = z.infer<typeof CalendarProblem>;

/** The `.env` keys PADE's OAuth client comes from. */
const CalendarKey = z.enum(["PADE_GOOGLE_CLIENT_ID", "PADE_GOOGLE_CLIENT_SECRET"]);

/** How a connect ended. */
export const CalendarConnectOutcome = z.enum([
  "connected",
  "cancelled",
  "unconfigured",
  "noBrowser",
  "timedOut",
  "declined",
  "noListener",
  "offline",
  "refused",
  "notSaved"
]);

export type CalendarConnectOutcome = z.infer<typeof CalendarConnectOutcome>;

/** How a disconnect ended. */
export const CalendarDisconnectOutcome = z.enum(["revoked", "notRevoked", "notDeleted"]);

export type CalendarDisconnectOutcome = z.infer<typeof CalendarDisconnectOutcome>;

/** A busy stretch of the primary calendar, in epoch milliseconds. */
const BusyStretch = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative()
});

/** The connected Google account: its full name and picture as a data address. */
const CalendarProfile = z.object({
  name: z.string().min(1),
  picture: z.string().startsWith("data:image/").nullable()
});

const EpochMilliseconds = z.number().int().nonnegative();

/** How the syncing stands. */
const CalendarSync = z.object({
  isSyncing: z.boolean(),
  /** When the last successful sync ended. */
  syncedAt: EpochMilliseconds.nullable(),
  /** Until when Google asked PADE to wait. */
  retryAt: EpochMilliseconds.nullable()
});

/** What asking for a sync did. */
export const CalendarSyncRequest = z.enum(["started", "alreadySyncing", "backingOff", "notConnected"]);

export type CalendarSyncRequest = z.infer<typeof CalendarSyncRequest>;

export const CalendarStatus = z.discriminatedUnion("state", [
  z.object({ state: z.literal(CalendarState.enum.disconnected) }),
  z.object({
    state: z.literal(CalendarState.enum.unconfigured),
    /** The `.env` keys connecting still needs. */
    missing: z.array(CalendarKey).min(1),
    /** Whether a connection is kept, to be disconnected. */
    isConnected: z.boolean()
  }),
  z.object({ state: z.literal(CalendarState.enum.connecting) }),
  z.object({
    state: z.literal(CalendarState.enum.reading),
    sync: CalendarSync
  }),
  z.object({
    state: z.literal(CalendarState.enum.connected),
    /** The busy stretch under way, else the next one. */
    next: BusyStretch.nullable(),
    /** Where the next stretch's event opens in the browser (the event's `htmlLink`,
     *  https://developers.google.com/workspace/calendar/api/v3/reference/events#htmlLink);
     *  null until read, or when this connection predates the events permission. */
    nextAddress: z.string().url().nullable(),
    /** Why the event could not be read, when Google would not answer. */
    nextAddressProblem: CalendarProblem.nullable(),
    /** Null until read, or when this connection predates the profile permission. */
    profile: CalendarProfile.nullable(),
    sync: CalendarSync
  }),
  z.object({
    state: z.literal(CalendarState.enum.unavailable),
    problem: CalendarProblem,
    sync: CalendarSync
  })
]);

export type CalendarStatus = z.infer<typeof CalendarStatus>;
