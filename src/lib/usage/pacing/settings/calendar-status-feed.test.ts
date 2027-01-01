import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

const bridge: {
  emit: (data: unknown) => Promise<void>;
  answers: ((status: unknown) => void)[];
  stopped: number;
} = vi.hoisted(() => ({
  emit: async () => undefined,
  answers: [],
  stopped: 0
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    CALENDAR_STATUS: "calendar_status"
  },
  EventType: {
    CALENDAR_STATUS_CHANGED: "calendar://status"
  },
  onMessage(_type: string, handler: (message: { data: unknown }) => Promise<void>) {
    bridge.emit = async data => await handler({ data });
    return fakeSubscription(() => {
      bridge.stopped += 1;
    });
  },
  async sendMessage() {
    return new Promise(resolve => {
      bridge.answers.push(resolve);
    });
  }
}));

const { followCalendarStatus } = await import("@/lib/usage/pacing/settings/calendar-status-feed");

function follow() {
  const shown: unknown[] = [];
  bridge.answers = [];
  const feed = followCalendarStatus({
    onStatus: status => shown.push(status),
    onChange: async () => undefined
  });
  return {
    feed,
    shown
  };
}

describe("followCalendarStatus", () => {
  it("drops a read answered after a change event that arrived while it was asked", async () => {
    const { feed, shown } = follow();
    const reading = feed.read();
    await vi.waitFor(() => expect(bridge.answers).toHaveLength(1));
    await bridge.emit("from-event");
    bridge.answers[0]("from-read");
    await reading;

    expect(shown).toEqual(["from-event"]);
  });

  it("lands only the newest of two overlapping reads", async () => {
    const { feed, shown } = follow();
    const first = feed.read();
    const second = feed.read();
    await vi.waitFor(() => expect(bridge.answers).toHaveLength(2));
    bridge.answers[1]("newer");
    bridge.answers[0]("older");
    await Promise.all([first, second]);

    expect(shown).toEqual(["newer"]);
  });

  it("stops listening when stopped", () => {
    const { feed } = follow();
    const before = bridge.stopped;
    feed.stop();

    expect(bridge.stopped).toBe(before + 1);
  });
});
