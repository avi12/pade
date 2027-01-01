import { describe, expect, it } from "vitest";

import { createKeyedSerialQueue, createSerialQueue } from "@/lib/util/async/serial-queue";

describe("createSerialQueue", () => {
  it("starts operations in the order asked", async () => {
    const enqueue = createSerialQueue();
    const events: string[] = [];
    const firstGate = Promise.withResolvers<void>();
    const first = enqueue(async () => {
      events.push("first started");
      await firstGate.promise;
      events.push("first finished");
    });
    const second = enqueue(async () => {
      events.push("second started");
    });
    await Promise.resolve();

    expect(events).toEqual(["first started"]);
    firstGate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(["first started", "first finished", "second started"]);
  });

  it("keeps the queue moving past a failed operation", async () => {
    const enqueue = createSerialQueue();
    const failed = enqueue(async () => {
      throw new Error("refused");
    });
    const next = enqueue(async () => "ran");

    await expect(failed).rejects.toThrow("refused");
    await expect(next).resolves.toBe("ran");
  });
});

describe("createKeyedSerialQueue", () => {
  it("queues work on one key and lets other keys run", async () => {
    const enqueue = createKeyedSerialQueue<string>();
    const events: string[] = [];
    const gate = Promise.withResolvers<void>();
    const slow = enqueue({
      key: "a",
      async operation() {
        events.push("a1 started");
        await gate.promise;
        events.push("a1 finished");
      }
    });
    const waiting = enqueue({
      key: "a",
      async operation() {
        events.push("a2 started");
      }
    });
    const other = enqueue({
      key: "b",
      async operation() {
        events.push("b started");
      }
    });
    await other;

    expect(events).toEqual(["a1 started", "b started"]);
    gate.resolve();
    await Promise.all([slow, waiting]);
    expect(events).toEqual(["a1 started", "b started", "a1 finished", "a2 started"]);
  });
});
