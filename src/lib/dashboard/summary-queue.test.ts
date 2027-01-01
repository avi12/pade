import { describe, expect, it } from "vitest";

import { createSummaryQueue, isPageInFront, isSummaryDue } from "@/lib/dashboard/summary-queue";
import type { SessionSummary } from "@/lib/dashboard/summary-queue";
import { SessionStatus, SummaryReplyKind } from "@/lib/types/agent";
import type { SummaryReply } from "@/lib/types/agent";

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
  return queueFor({
    reply,
    isLive: () => true
  });
}

function queueFor({ reply, isLive }: { reply: SummaryReply; isLive: (id: string) => boolean }) {
  const summaries = new Map<string, SessionSummary>();
  const asked: string[] = [];
  const queue = createSummaryQueue({
    summaries,
    async request(session: { id: string }) {
      asked.push(session.id);
      return reply;
    },
    isLive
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
  it("drops a reply for a session closed while it was asked about", async () => {
    const { summaries, pulse } = queueFor({
      reply: WRITTEN,
      isLive: () => false
    });
    await pulse();
    expect(summaries.size).toBe(0);
  });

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

describe("isPageInFront", () => {
  function page({ isHidden, isFocused }: { isHidden: boolean; isFocused: boolean }) {
    return {
      hidden: isHidden,
      hasFocus: () => isFocused
    };
  }

  it("counts a page on screen with the focus", () => {
    expect(
      isPageInFront(
        page({
          isHidden: false,
          isFocused: true
        })
      )
    ).toBe(true);
  });

  it("counts out a hidden page and one without the focus", () => {
    expect(
      isPageInFront(
        page({
          isHidden: true,
          isFocused: true
        })
      )
    ).toBe(false);
    expect(
      isPageInFront(
        page({
          isHidden: false,
          isFocused: false
        })
      )
    ).toBe(false);
  });
});

describe("isSummaryDue", () => {
  it("summarizes a working or idle agent the first time", () => {
    expect(
      isSummaryDue({
        status: SessionStatus.enum.working,
        statusSince: NOW,
        summarizedAt: null,
        now: NOW
      })
    ).toBe(true);
    expect(
      isSummaryDue({
        status: SessionStatus.enum.starting,
        statusSince: NOW,
        summarizedAt: null,
        now: NOW
      })
    ).toBe(false);
  });

  it("re-summarizes once an agent stops after its last summary", () => {
    expect(
      isSummaryDue({
        status: SessionStatus.enum.ready,
        statusSince: NOW - MINUTE_MS,
        summarizedAt: NOW - 2 * MINUTE_MS,
        now: NOW
      })
    ).toBe(true);
    expect(
      isSummaryDue({
        status: SessionStatus.enum.ready,
        statusSince: NOW - 3 * MINUTE_MS,
        summarizedAt: NOW - 2 * MINUTE_MS,
        now: NOW
      })
    ).toBe(false);
  });

  it("refreshes a working agent every couple of minutes, never faster", () => {
    expect(
      isSummaryDue({
        status: SessionStatus.enum.working,
        statusSince: NOW - 10 * MINUTE_MS,
        summarizedAt: NOW - 3 * MINUTE_MS,
        now: NOW
      })
    ).toBe(true);
    expect(
      isSummaryDue({
        status: SessionStatus.enum.working,
        statusSince: NOW - 10 * MINUTE_MS,
        summarizedAt: NOW - MINUTE_MS,
        now: NOW
      })
    ).toBe(false);
  });
});
