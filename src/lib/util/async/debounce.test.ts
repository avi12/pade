import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { debounced, probeWhenQuiet } from "@/lib/util/async/debounce";

const DELAY_MILLISECONDS = 100;

describe("debounced", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs once after a burst settles", async () => {
    let runs = 0;
    const refresh = debounced({
      async task() {
        runs += 1;
      },
      delayMilliseconds: DELAY_MILLISECONDS
    });
    refresh.schedule();
    refresh.schedule();
    await vi.advanceTimersByTimeAsync(DELAY_MILLISECONDS);
    expect(runs).toBe(1);
  });

  it("drops a pending run on cancel", async () => {
    let runs = 0;
    const refresh = debounced({
      async task() {
        runs += 1;
      },
      delayMilliseconds: DELAY_MILLISECONDS
    });
    refresh.schedule();
    refresh.cancel();
    await vi.advanceTimersByTimeAsync(DELAY_MILLISECONDS);
    expect(runs).toBe(0);
  });
});

describe("probeWhenQuiet", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hands over the probe's answer", async () => {
    const answers: number[] = [];
    probeWhenQuiet({
      probe: async () => 1,
      fallback: 0,
      delayMilliseconds: DELAY_MILLISECONDS,
      onSettled: answer => answers.push(answer)
    });
    await vi.advanceTimersByTimeAsync(DELAY_MILLISECONDS);
    expect(answers).toEqual([1]);
  });

  it("hands over the fallback when the probe rejects", async () => {
    const answers: number[] = [];
    probeWhenQuiet({
      probe: () => Promise.reject(new Error("offline")),
      fallback: 0,
      delayMilliseconds: DELAY_MILLISECONDS,
      onSettled: answer => answers.push(answer)
    });
    await vi.advanceTimersByTimeAsync(DELAY_MILLISECONDS);
    expect(answers).toEqual([0]);
  });

  it("drops an answer still in flight at teardown", async () => {
    const answers: number[] = [];
    const pending = Promise.withResolvers<number>();
    const teardown = probeWhenQuiet({
      probe: () => pending.promise,
      fallback: 0,
      delayMilliseconds: DELAY_MILLISECONDS,
      onSettled: answer => answers.push(answer)
    });
    await vi.advanceTimersByTimeAsync(DELAY_MILLISECONDS);
    teardown();
    pending.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([]);
  });
});
