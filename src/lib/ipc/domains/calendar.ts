import { NO_REPLY } from "@/lib/ipc/domains/no-reply";
import {
  CalendarConnectOutcome,
  CalendarDisconnectOutcome,
  CalendarStatus,
  CalendarSyncRequest
} from "@/lib/types/calendar";
import type { z } from "@/lib/zod";

export const CALENDAR_COMMANDS = {
  CALENDAR_STATUS: "calendar_status",
  CALENDAR_CONNECT: "calendar_connect",
  CALENDAR_CANCEL_CONNECT: "calendar_cancel_connect",
  CALENDAR_DISCONNECT: "calendar_disconnect",
  CALENDAR_SYNC: "calendar_sync"
} as const;

export const CALENDAR_EVENTS = {
  CALENDAR_STATUS_CHANGED: "calendar://status"
} as const;

export interface CalendarCommandProtocol {
  /** Where the Google Calendar connection stands. */
  [CALENDAR_COMMANDS.CALENDAR_STATUS]: () => CalendarStatus;
  /** Sign in with the client from the `.env` file; answers once the
   *  browser came back, the wait ran out or it was cancelled. */
  [CALENDAR_COMMANDS.CALENDAR_CONNECT]: () => CalendarConnectOutcome;
  [CALENDAR_COMMANDS.CALENDAR_CANCEL_CONNECT]: () => void;
  /** Delete the connection and revoke it at Google. */
  [CALENDAR_COMMANDS.CALENDAR_DISCONNECT]: () => CalendarDisconnectOutcome;
  /** Read the calendar now, restarting the timer. */
  [CALENDAR_COMMANDS.CALENDAR_SYNC]: () => CalendarSyncRequest;
}

export const CALENDAR_RESPONSE_SCHEMAS = {
  [CALENDAR_COMMANDS.CALENDAR_STATUS]: CalendarStatus,
  [CALENDAR_COMMANDS.CALENDAR_CONNECT]: CalendarConnectOutcome,
  [CALENDAR_COMMANDS.CALENDAR_CANCEL_CONNECT]: NO_REPLY,
  [CALENDAR_COMMANDS.CALENDAR_DISCONNECT]: CalendarDisconnectOutcome,
  [CALENDAR_COMMANDS.CALENDAR_SYNC]: CalendarSyncRequest
} satisfies { [Key in keyof CalendarCommandProtocol]: z.ZodType<ReturnType<CalendarCommandProtocol[Key]>> };

export interface CalendarEventProtocol {
  /** The connection changed, or its busy times were read again. */
  [CALENDAR_EVENTS.CALENDAR_STATUS_CHANGED]: (data: CalendarStatus) => void;
}

export const CALENDAR_PAYLOAD_SCHEMAS = {
  [CALENDAR_EVENTS.CALENDAR_STATUS_CHANGED]: CalendarStatus
} satisfies { [Key in keyof CalendarEventProtocol]: z.ZodType<Parameters<CalendarEventProtocol[Key]>[0]> };
