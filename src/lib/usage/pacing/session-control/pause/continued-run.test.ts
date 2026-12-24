import { describe, expect, it } from "vitest";

import { continuedRunAt, judgeContinuedRun } from "@/lib/usage/pacing/session-control/pause/continued-run";
import type { ContinuedRun } from "@/lib/usage/pacing/session-control/pause/continued-run";

const NOW = Date.UTC(2026, 10, 7, 12);
const GAP = 60_000;

function judge({
  isRunActive = true,
  isUserAway = false,
  allowedGap = null,
  later = 0,
  run = continuedRunAt(NOW)
}: {
  isRunActive?: boolean;
  isUserAway?: boolean;
  allowedGap?: number | null;
  later?: number;
  run?: ContinuedRun | null;
}) {
  return judgeContinuedRun({
    run: run ?? continuedRunAt(NOW),
    isRunActive,
    isUserAway,
    allowedGap,
    now: NOW + later
  });
}

describe("a continued run", () => {
  it("is over once it goes quiet, not before it started", () => {
    expect(judge({ isRunActive: false }).isLeftAlone).toBe(true);
    const underway = judge({}).run;
    expect(
      judge({
        run: underway,
        isRunActive: false
      }).run
    ).toBeNull();
  });

  it("goes back on the schedule once Windows says the user is away, until touched", () => {
    const away = judge({ isUserAway: true });
    expect(away.isLeftAlone).toBe(false);
    expect(judge({ run: away.run }).isLeftAlone).toBe(false);
    expect(judge({ run: continuedRunAt(NOW) }).isLeftAlone).toBe(true);
  });

  it("goes back on it past the allowed gap, and has no limit without one", () => {
    expect(
      judge({
        allowedGap: GAP,
        later: GAP + 1
      }).isLeftAlone
    ).toBe(false);
    expect(
      judge({
        allowedGap: GAP,
        later: GAP
      }).isLeftAlone
    ).toBe(true);
    expect(judge({ later: GAP * GAP }).isLeftAlone).toBe(true);
  });
});
