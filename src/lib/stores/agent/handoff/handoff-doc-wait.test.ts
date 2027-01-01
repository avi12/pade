import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

const bridge: {
  probes: ((probe: { isFile: boolean }) => void)[];
  stops: number;
} = vi.hoisted(() => ({
  probes: [],
  stops: 0
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    WORKSPACE_PROBE_PATH: "workspace_probe_path"
  },
  EventType: {
    FEED_CHANGE: "feed://change"
  },
  onMessage: () =>
    fakeSubscription(() => {
      bridge.stops += 1;
    }),
  async sendMessage() {
    return new Promise(resolve => {
      bridge.probes.push(resolve);
    });
  }
}));

const { waitForFile } = await import("@/lib/stores/agent/handoff/handoff-doc-wait");
const { createHandoffTimers } = await import("@/lib/stores/agent/handoff/handoff-timers");

const POLL_MS = 1000;
const TIMEOUT_MS = 300_000;

beforeEach(() => {
  vi.useFakeTimers();
  bridge.probes = [];
  bridge.stops = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

function wait({ isOpen = true }: { isOpen?: boolean } = {}) {
  const timers = createHandoffTimers();
  const waiting = waitForFile({
    timers,
    isStillOpen: () => isOpen,
    sessionId: "a",
    docPath: "C:/project/continue-a.md",
    name: "continue-a.md"
  });
  return {
    timers,
    waiting
  };
}

describe("waitForFile", () => {
  it("stops its listener when the wait ends before the listener was confirmed", async () => {
    const { timers, waiting } = wait({
      isOpen: false
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);

    await expect(waiting).resolves.toBe(false);
    expect(bridge.stops).toBe(1);
    expect(timers.pendingUnlistens.size).toBe(0);
  });

  it("arms no further poll when a probe answers after the wait timed out", async () => {
    const { waiting } = wait();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    const probesBefore = bridge.probes.length;
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe(false);

    bridge.probes.at(-1)?.({
      isFile: false
    });
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);

    expect(bridge.probes).toHaveLength(probesBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms no further poll once the controller disposed the wait", async () => {
    const { timers } = wait();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(bridge.probes).toHaveLength(1);
    timers.dispose();

    bridge.probes[0]({
      isFile: false
    });
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);

    expect(bridge.probes).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
