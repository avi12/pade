import { describe, expect, it } from "vitest";

import { isStillRunningAfterInterrupt } from "@/lib/usage/pacing/session-control/pause/subagents-after-interrupt";

const INTERRUPTED_AT = 1000;
const LAST_LINE_AT = 2000;
const WORKING_AT = 60_000;

function isStillRunning({
  writtenAt,
  hasBackgroundAgents = false
}: {
  writtenAt: number;
  hasBackgroundAgents?: boolean;
}) {
  return isStillRunningAfterInterrupt({
    subagents: [{ writtenAt }],
    hasBackgroundAgents,
    interruptedAt: INTERRUPTED_AT
  });
}

describe("isStillRunningAfterInterrupt", () => {
  it("lets a stopped sub agent write its last line", () => {
    expect(isStillRunning({ writtenAt: LAST_LINE_AT })).toBe(false);
  });

  it("asks when one still writes, or the agent still reports background work", () => {
    expect(isStillRunning({ writtenAt: WORKING_AT })).toBe(true);
    expect(
      isStillRunning({
        writtenAt: 0,
        hasBackgroundAgents: true
      })
    ).toBe(true);
  });
});
