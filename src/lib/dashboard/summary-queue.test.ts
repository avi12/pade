import { describe, expect, it } from "vitest";

import { createSummaryQueue } from "@/lib/dashboard/summary-queue";
import type { SessionSummary } from "@/lib/dashboard/summary-queue";
import { SummaryReplyKind } from "@/lib/ipc/domains/agent";
import type { SummaryReply } from "@/lib/ipc/domains/agent";
import { SessionStatus } from "@/lib/types/agent";

const NOW = 10_000_000;
const MINUTE_MS = 60_000;
const SESSIONS = [{ id: "first" }, { id: "second" }];
const WRITTEN: SummaryReply = {
  kind: SummaryReplyKind.enum.written,
  text: "Fixed the toast"
};

function working() {
  return {
    status: SessionStatus.enum.working,
    statusSince: 0
  };
}

function queueAnswering(reply: SummaryReply) {
  const summaries = new Map<string, SessionSummary>();
  const asked: string[] = [];
  const queue = createSummaryQueue({
    summaries,
    async request(session: { id: string }) {
      asked.push(session.id);
      return reply;
    }
  });
  function pulse(now = NOW) {
    return queue.pulse({
      sessions: SESSIONS,
      statusOf: working,
      now
    });
  }

  return {
    summaries,
    asked,
    pulse
  };
}

describe("createSummaryQueue", () => {
  it("asks about one session a pulse, never a burst", async () => {
    const { asked, pulse } = queueAnswering(WRITTEN);
    await Promise.all([pulse(), pulse()]);
    expect(asked).toEqual(["first"]);

    await pulse();
    expect(asked).toEqual(["first", "second"]);
  });

  it("refreshes only what is stale, the stalest first", async () => {
    const { summaries, asked, pulse } = queueAnswering(WRITTEN);
    summaries.set("first", {
      text: "recent",
      at: NOW - 3 * MINUTE_MS
    });
    summaries.set("second", {
      text: "older",
      at: NOW - 5 * MINUTE_MS
    });
    await pulse();
    await pulse();
    await pulse();
    expect(asked).toEqual(["second", "first"]);
  });

  it("keeps a deferred session due", async () => {
    const { summaries, asked, pulse } = queueAnswering({ kind: SummaryReplyKind.enum.deferred });
    await pulse();
    await pulse();
    expect(asked).toEqual(["first", "first"]);
    expect(summaries.size).toBe(0);
  });

  it("does not ask again right after a look that wrote nothing", async () => {
    const { summaries, asked, pulse } = queueAnswering({ kind: SummaryReplyKind.enum.nothing });
    await pulse();
    await pulse();
    await pulse();
    expect(asked).toEqual(["first", "second"]);
    expect(summaries.get("first")?.text).toBeNull();
  });
});
