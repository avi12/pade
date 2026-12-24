import { describe, expect, it } from "vitest";

import {
  addGap,
  allowedUnattendedGap,
  EMPTY_RHYTHM,
  MINIMUM_GAPS
} from "@/lib/usage/pacing/session-control/pause/interaction-rhythm";
import type { Rhythm } from "@/lib/usage/pacing/session-control/pause/interaction-rhythm";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const MANY = 30;

function replying({
  gap,
  times,
  key = "a",
  rhythm = EMPTY_RHYTHM
}: {
  gap: number;
  times: number;
  key?: string;
  rhythm?: Rhythm;
}) {
  let next = rhythm;
  for (let i = 0; i < times; i += 1) {
    next = addGap({
      rhythm: next,
      key,
      gap
    });
  }

  return next;
}

function allowed({ rhythm, key = "a" }: { rhythm: Rhythm; key?: string }) {
  return allowedUnattendedGap({
    rhythm,
    key
  });
}

describe("allowedUnattendedGap", () => {
  it("is short for a fast replier and long for a slow one", () => {
    const fast = replying({
      gap: 30 * SECOND,
      times: MINIMUM_GAPS
    });
    const slow = replying({
      gap: 20 * MINUTE,
      times: MINIMUM_GAPS
    });
    expect(allowed({ rhythm: fast })).toBe(30 * SECOND);
    expect(allowed({ rhythm: slow })).toBe(20 * MINUTE);
  });

  it("sets no limit while the history is sparse", () => {
    const sparse = replying({
      gap: MINUTE,
      times: MINIMUM_GAPS - 1
    });
    expect(allowed({ rhythm: sparse })).toBeNull();
    expect(allowed({ rhythm: EMPTY_RHYTHM })).toBeNull();
  });

  it("prefers the session's own gaps, else the user's across sessions", () => {
    const both = replying({
      key: "b",
      gap: 10 * MINUTE,
      times: MINIMUM_GAPS,
      rhythm: replying({
        gap: MINUTE,
        times: MINIMUM_GAPS
      })
    });
    expect(allowed({ rhythm: both })).toBe(MINUTE);
    expect(
      allowed({
        rhythm: both,
        key: "new"
      })
    ).toBe(10 * MINUTE);
  });

  it("ignores one ordinary long pause and follows recent behaviour", () => {
    const paused = replying({
      gap: 60 * MINUTE,
      times: 1,
      rhythm: replying({
        gap: MINUTE,
        times: MANY
      })
    });
    expect(allowed({ rhythm: paused })).toBe(MINUTE);
    const slowed = replying({
      gap: 5 * MINUTE,
      times: MINIMUM_GAPS,
      rhythm: paused
    });
    expect(allowed({ rhythm: slowed })).toBe(5 * MINUTE);
  });
});
