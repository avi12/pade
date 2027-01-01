import { describe, expect, it } from "vitest";

import { shownStatus } from "@/lib/stores/session/shown-status";
import { SessionStatus } from "@/lib/types/agent";

describe("shownStatus", () => {
  it("keeps a quiet session working while the agent reports work in flight", () => {
    expect(
      shownStatus({
        status: SessionStatus.enum.ready,
        isAgentBusy: true
      })
    ).toBe(SessionStatus.enum.working);
  });

  it("shows a quiet session ready once the agent reports nothing in flight", () => {
    expect(
      shownStatus({
        status: SessionStatus.enum.ready,
        isAgentBusy: false
      })
    ).toBe(SessionStatus.enum.ready);
  });

  it("never turns an exited or starting session into working", () => {
    for (const status of [SessionStatus.enum.exited, SessionStatus.enum.starting]) {
      expect(
        shownStatus({
          status,
          isAgentBusy: true
        })
      ).toBe(status);
    }
  });
});
