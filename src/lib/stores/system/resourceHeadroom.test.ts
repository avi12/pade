import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge: {
  loads: ((load: { memoryUsedPercent: number; cpuBusyPercent: number | null }) => void)[];
} = vi.hoisted(() => ({
  loads: []
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    SYSTEM_LOAD: "system_load"
  },
  async sendMessage() {
    return new Promise(resolve => {
      bridge.loads.push(resolve);
    });
  }
}));

vi.mock("@/lib/agent/submit-prompt", () => ({
  submitPastedPrompt: async () => undefined
}));

const { createResourceHeadroom, latestSystemLoad } = await import("@/lib/stores/system/resourceHeadroom.svelte");

const SAMPLE_MS = 5000;

function headroom() {
  return createResourceHeadroom({
    sessions: () => [],
    listedAgentCount: () => 1,
    isWorking: () => false,
    pacingHold: () => ({
      isStopped: false,
      isBlockingSpawns: false,
      wrappingUp: 0
    }),
    headroom: () => 20,
    announce: () => undefined
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  bridge.loads = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createResourceHeadroom", () => {
  it("drops a reading that lands after it was disposed", async () => {
    const store = headroom();
    store.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.loads).toHaveLength(1);
    store.dispose();

    bridge.loads[0]({
      memoryUsedPercent: 50,
      cpuBusyPercent: 10
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(latestSystemLoad()).toBeNull();
  });

  it("runs one sampling timer however often it is started", async () => {
    const store = headroom();
    store.start();
    store.start();
    await vi.advanceTimersByTimeAsync(0);
    bridge.loads[0]({
      memoryUsedPercent: 50,
      cpuBusyPercent: 10
    });
    await vi.advanceTimersByTimeAsync(SAMPLE_MS);

    expect(bridge.loads).toHaveLength(2);
    store.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
