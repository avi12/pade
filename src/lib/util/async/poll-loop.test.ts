import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPollLoop } from "@/lib/util/async/poll-loop";

const INTERVAL_MS = 1000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function gatedLoop() {
  const passes: (() => void)[] = [];
  const loop = createPollLoop({
    intervalMs: INTERVAL_MS,
    run: async () =>
      new Promise<void>(resolve => {
        passes.push(resolve);
      })
  });
  return {
    loop,
    passes
  };
}

describe("createPollLoop", () => {
  it("never starts a second pass while one is still running", async () => {
    const { loop, passes } = gatedLoop();
    loop.schedule();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(passes).toHaveLength(1);

    loop.schedule();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);
    expect(passes).toHaveLength(1);

    passes[0]();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(passes).toHaveLength(2);
  });

  it("arms nothing once disposed mid-pass", async () => {
    const { loop, passes } = gatedLoop();
    loop.schedule();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    loop.dispose();
    expect(loop.isDisposed()).toBe(true);

    passes[0]();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);

    expect(passes).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
