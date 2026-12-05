import { describe, expect, it } from "vitest";

import { AbsenceSource } from "@/lib/types/absence";
import type { Absence } from "@/lib/types/absence";
import { PresenceDistrust } from "@/lib/types/presence";
import { absenceStatus, presenceStatus } from "@/lib/usage/pacing/presence/absence-status";

const NOW = new Date(2026, 9, 13, 12, 0, 0, 0).getTime();
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const RESET = NOW + 5 * DAY_MS;

function absence({ from, hours, source }: { from: number; hours: number; source: Absence["source"] }) {
  return {
    start: NOW + from,
    end: NOW + from + hours * HOUR_MS,
    confidence: 1,
    source
  } satisfies Absence;
}

function status(plan: Absence[]) {
  return absenceStatus({
    plan,
    resetAt: RESET,
    now: NOW
  });
}

describe("absenceStatus", () => {
  it("says what it borrows from, and which source says so", () => {
    const tomorrow = {
      from: DAY_MS,
      hours: 24
    };
    expect(
      status([
        absence({
          ...tomorrow,
          source: AbsenceSource.enum.calendar
        })
      ])
    ).toMatch(/^Using more now: you're away tomorrow from /);
    expect(
      status([
        absence({
          ...tomorrow,
          source: AbsenceSource.enum.habit
        })
      ])
    ).toMatch(/^Using more now: you're usually away tomorrow from /);
    expect(status([])).toBeNull();
  });

  it("says it is spreading work through the absence under way", () => {
    const underWay = {
      from: -HOUR_MS,
      hours: 2
    };
    expect(
      status([
        absence({
          ...underWay,
          source: AbsenceSource.enum.calendar
        })
      ])
    ).toMatch(/^Spreading work over your event until /);
    expect(
      status([
        absence({
          ...underWay,
          source: AbsenceSource.enum.live
        })
      ])
    ).toBe("Spreading work while you're away");
  });
});

describe("presenceStatus", () => {
  it("says why Windows isn't used when there is nothing else to say", () => {
    for (const distrust of PresenceDistrust.options) {
      const reading = {
        isPresent: null,
        distrust,
        absences: []
      };
      expect(
        presenceStatus({
          reading,
          absence: null
        })
      ).toMatch(/so it isn't used$/);
    }
  });

  it("waits for a weekly limit", () => {
    expect(
      presenceStatus({
        reading: null,
        absence: null
      })
    ).toBe("No weekly limit read yet");
  });
});
