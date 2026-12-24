// What the pacing card says about the Google Calendar connection.

import {
  CalendarConnectOutcome,
  CalendarDisconnectOutcome,
  CalendarProblem,
  CalendarState,
  CalendarSyncRequest
} from "@/lib/types/calendar";
import type { CalendarStatus } from "@/lib/types/calendar";
import { spokenTime } from "@/lib/usage/pacing/engine/steps/pacing-policy";

const PROBLEM_LINES: Record<CalendarProblem, string> = {
  [CalendarProblem.enum.offline]: "Can't reach Google, so only Windows counts for now",
  [CalendarProblem.enum.expired]: "Google ended the connection, connect again",
  [CalendarProblem.enum.rateLimited]: "Google asked PADE to slow down, trying again later",
  [CalendarProblem.enum.refused]: "Google refused the request, so only Windows counts for now",
  [CalendarProblem.enum.failed]: "Google didn't answer properly, so only Windows counts for now"
};

const CALENDAR_DAY_URL = "https://calendar.google.com/calendar/u/0/r/day";
const LIST = new Intl.ListFormat("en");

/** What a connect adds to the card; empty when the status line says it all. */
export const CONNECT_NOTES: Record<CalendarConnectOutcome, string> = {
  [CalendarConnectOutcome.enum.connected]: "",
  [CalendarConnectOutcome.enum.cancelled]: "",
  [CalendarConnectOutcome.enum.unconfigured]: "Add the two Google client keys to the .env first",
  [CalendarConnectOutcome.enum.noBrowser]: "Couldn't open your browser",
  [CalendarConnectOutcome.enum.timedOut]: "Sign-in took too long, try again",
  [CalendarConnectOutcome.enum.declined]: "Google sign-in was declined",
  [CalendarConnectOutcome.enum.noListener]: "Couldn't listen for Google's answer",
  [CalendarConnectOutcome.enum.offline]: "Couldn't reach Google",
  [CalendarConnectOutcome.enum.refused]: "Google didn't finish the sign-in, try again",
  [CalendarConnectOutcome.enum.notSaved]: "Couldn't save the connection"
};

export const DISCONNECT_NOTES: Record<CalendarDisconnectOutcome, string> = {
  [CalendarDisconnectOutcome.enum.revoked]: "",
  [CalendarDisconnectOutcome.enum.notRevoked]:
    "Removed here, but Google didn't confirm. Remove PADE at myaccount.google.com/connections",
  [CalendarDisconnectOutcome.enum.notDeleted]: "Couldn't delete the connection"
};

/** Where to open the upcoming stretch: its event, else its day. */
export function calendarOpenAddress({ status, now }: { status: CalendarStatus; now: number }) {
  const stretch = upcomingBusyOf({
    status,
    now
  });
  const isNothingToOpen = stretch === null || status.state !== CalendarState.enum.connected;
  if (isNothingToOpen) {
    return null;
  }

  return (
    status.nextAddress ??
    calendarDayAddress({
      stretch,
      now
    })
  );
}

const OPEN_EVENT_HINT = "Open it in Google Calendar";

/** What the link says it opens: the event, or why it is only the day. */
export function calendarOpenHint(status: CalendarStatus) {
  if (status.state !== CalendarState.enum.connected) {
    return OPEN_EVENT_HINT;
  }

  const isEventKnown = status.nextAddress !== null;
  if (isEventKnown) {
    return OPEN_EVENT_HINT;
  }

  if (status.nextAddressProblem !== null) {
    return `Opens the day: Google said "${status.nextAddressProblem}" when asked for the event`;
  }

  return "Opens the day: the event itself is not read yet";
}

/** Who is connected, or null while unknown or without a connection. */
export function calendarProfileOf(status: CalendarStatus) {
  return status.state === CalendarState.enum.connected ? status.profile : null;
}

/** The connection's syncing, or null without one. */
export function calendarSyncOf(status: CalendarStatus) {
  return "sync" in status ? status.sync : null;
}

/** When the calendar was last read and, after a rate limit, when it is next. */
export function syncLine({ status, now }: { status: CalendarStatus; now: number }) {
  const sync = calendarSyncOf(status);
  if (sync === null) {
    return "";
  }

  if (sync.isSyncing) {
    return "Syncing";
  }

  const parts = [];
  if (sync.syncedAt !== null) {
    const time = spokenTime({
      time: sync.syncedAt,
      now
    });
    parts.push(`Last synced ${time}`);
  }

  if (sync.retryAt !== null && sync.retryAt > now) {
    const time = spokenTime({
      time: sync.retryAt,
      now
    });
    parts.push(`next try ${time}`);
  }

  return parts.join(", ");
}

/** What pressing "Sync now" adds; empty when the sync line says it all. */
export const SYNC_NOTES: Record<CalendarSyncRequest, string> = {
  [CalendarSyncRequest.enum.started]: "",
  [CalendarSyncRequest.enum.alreadySyncing]: "",
  [CalendarSyncRequest.enum.backingOff]: "Google asked PADE to wait, so it can't sync yet",
  [CalendarSyncRequest.enum.notConnected]: "There is no connection to sync"
};

/** The busy stretch under way or coming up, or null when nothing is ahead. */
export function upcomingBusyOf({ status, now }: { status: CalendarStatus; now: number }) {
  if (status.state !== CalendarState.enum.connected) {
    return null;
  }

  const { next } = status;
  const isNothingAhead = next === null || next.end <= now;
  return isNothingAhead ? null : next;
}

/** Google Calendar's day view of the stretch: where the link goes when the event
 *  itself is unknown (a connection made before the events permission). */
export function calendarDayAddress({ stretch, now }: { stretch: { start: number }; now: number }) {
  const day = new Date(Math.max(stretch.start, now));
  return `${CALENDAR_DAY_URL}/${day.getFullYear()}/${day.getMonth() + 1}/${day.getDate()}`;
}

export function calendarLine({ status, now }: { status: CalendarStatus; now: number }) {
  if (status.state === CalendarState.enum.disconnected) {
    return "Not connected";
  }

  if (status.state === CalendarState.enum.unconfigured) {
    return `Add ${LIST.format(status.missing)} to %APPDATA%\\pade\\.env to connect`;
  }

  if (status.state === CalendarState.enum.connecting) {
    return "Finish signing in in your browser";
  }

  if (status.state === CalendarState.enum.reading) {
    return "Connected - reading your busy times";
  }

  if (status.state === CalendarState.enum.unavailable) {
    return PROBLEM_LINES[status.problem];
  }

  const next = upcomingBusyOf({
    status,
    now
  });
  if (next === null) {
    return "Connected - nothing coming up";
  }

  const isUnderWay = next.start <= now;
  const time = spokenTime({
    time: isUnderWay ? next.end : next.start,
    now
  });
  return isUnderWay ? `Connected - busy until ${time}` : `Connected - next event ${time}`;
}

/** Whether there is a connection to disconnect. */
export function isCalendarConnected(status: CalendarStatus) {
  if (status.state === CalendarState.enum.unconfigured) {
    return status.isConnected;
  }

  return status.state !== CalendarState.enum.disconnected && status.state !== CalendarState.enum.connecting;
}

/** Whether connecting is the way forward: no connection, or an ended one. */
export function isCalendarConnectable(status: CalendarStatus) {
  if (status.state === CalendarState.enum.unavailable) {
    return status.problem === CalendarProblem.enum.expired;
  }

  return status.state === CalendarState.enum.disconnected;
}
