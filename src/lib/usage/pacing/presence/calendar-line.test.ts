import { describe, expect, it } from "vitest";

import { CalendarProblem, CalendarState, CalendarStatus } from "@/lib/types/calendar";
import {
  calendarDayAddress,
  calendarLine,
  calendarOpenAddress,
  calendarProfileOf,
  isCalendarConnectable,
  isCalendarConnected,
  syncLine,
  upcomingBusyOf
} from "@/lib/usage/pacing/presence/calendar-line";

const NOW = new Date(2026, 11, 5, 12, 0, 0, 0).getTime();
const HOUR_MS = 60 * 60_000;

const IDLE_SYNC = {
  isSyncing: false,
  syncedAt: NOW,
  retryAt: null
};

function connected(next: Extract<CalendarStatus, { state: typeof CalendarState.enum.connected }>["next"]) {
  return {
    state: CalendarState.enum.connected,
    next,
    nextAddress: null,
    nextAddressProblem: null,
    profile: null,
    sync: IDLE_SYNC
  } satisfies CalendarStatus;
}

function line(status: CalendarStatus) {
  return calendarLine({
    status,
    now: NOW
  });
}

describe("calendarLine", () => {
  it("says when the next event starts, or when the current one ends", () => {
    const next = {
      start: NOW + HOUR_MS,
      end: NOW + 2 * HOUR_MS
    };
    expect(line(connected(next))).toMatch(/^Connected - next event /);
    const underWay = {
      start: NOW - HOUR_MS,
      end: NOW + HOUR_MS
    };
    expect(line(connected(underWay))).toMatch(/^Connected - busy until /);
  });

  it("names nothing once there is no event ahead", () => {
    const passed = {
      start: NOW - 2 * HOUR_MS,
      end: NOW - HOUR_MS
    };
    expect(line(connected(passed))).toBe("Connected - nothing coming up");
    expect(line(connected(null))).toBe("Connected - nothing coming up");
  });

  it("tells when it last synced and when a held back sync comes", () => {
    const heldBack = CalendarStatus.parse({
      state: CalendarState.enum.unavailable,
      problem: CalendarProblem.enum.rateLimited,
      sync: {
        ...IDLE_SYNC,
        retryAt: NOW + HOUR_MS
      }
    });
    expect(
      syncLine({
        status: heldBack,
        now: NOW
      })
    ).toMatch(/^Last synced .+, next try /);
  });

  it("names the missing keys instead of offering to connect", () => {
    const unconfigured = CalendarStatus.parse({
      state: CalendarState.enum.unconfigured,
      missing: ["PADE_GOOGLE_CLIENT_ID", "PADE_GOOGLE_CLIENT_SECRET"],
      isConnected: false
    });
    expect(line(unconfigured)).toContain("Add PADE_GOOGLE_CLIENT_ID and PADE_GOOGLE_CLIENT_SECRET to ");
    expect(isCalendarConnectable(unconfigured)).toBe(false);
    expect(isCalendarConnected(unconfigured)).toBe(false);
  });

  it("offers connecting again only for an ended connection", () => {
    const expired = CalendarStatus.parse({
      state: CalendarState.enum.unavailable,
      problem: CalendarProblem.enum.expired,
      sync: IDLE_SYNC
    });
    const offline = CalendarStatus.parse({
      state: CalendarState.enum.unavailable,
      problem: CalendarProblem.enum.offline,
      sync: IDLE_SYNC
    });
    expect(isCalendarConnectable(expired)).toBe(true);
    expect(isCalendarConnectable(offline)).toBe(false);
    expect(isCalendarConnected(offline)).toBe(true);
    expect(isCalendarConnected({ state: CalendarState.enum.connecting })).toBe(false);
  });
});

describe("calendarProfileOf", () => {
  it("answers who is connected, and nobody otherwise", () => {
    const profile = {
      name: "Ada Lovelace",
      picture: null
    };

    const withProfile = {
      ...connected(null),
      profile
    };

    expect(calendarProfileOf(withProfile)).toEqual(profile);
    expect(calendarProfileOf(connected(null))).toBeNull();
    const disconnected = {
      state: CalendarState.enum.disconnected
    } satisfies CalendarStatus;

    expect(calendarProfileOf(disconnected)).toBeNull();
  });
});

describe("upcomingBusyOf and calendarDayAddress", () => {
  it("finds the stretch ahead and addresses its day, today when it is under way", () => {
    const ahead = {
      start: NOW + 3_600_000,
      end: NOW + 7_200_000
    };
    const underWay = {
      start: NOW - 3_600_000,
      end: NOW + 3_600_000
    };
    const day = new Date(NOW);
    const today = `/${day.getFullYear()}/${day.getMonth() + 1}/${day.getDate()}`;

    expect(
      upcomingBusyOf({
        status: connected(ahead),
        now: NOW
      })
    ).toEqual(ahead);
    expect(
      upcomingBusyOf({
        status: connected(null),
        now: NOW
      })
    ).toBeNull();
    expect(
      calendarDayAddress({
        stretch: underWay,
        now: NOW
      })
    ).toBe(`https://calendar.google.com/calendar/u/0/r/day${today}`);
  });
});

describe("calendarOpenAddress", () => {
  it("opens the event when its address is known, else the day", () => {
    const stretch = {
      start: NOW + 3_600_000,
      end: NOW + 7_200_000
    };
    const withEvent = {
      ...connected(stretch),
      nextAddress: "https://www.google.com/calendar/event?eid=abc"
    };

    expect(
      calendarOpenAddress({
        status: withEvent,
        now: NOW
      })
    ).toBe("https://www.google.com/calendar/event?eid=abc");
    expect(
      calendarOpenAddress({
        status: connected(stretch),
        now: NOW
      })
    ).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/u\/0\/r\/day\//);
    expect(
      calendarOpenAddress({
        status: connected(null),
        now: NOW
      })
    ).toBeNull();
  });
});
