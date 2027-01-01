import { describe, expect, it } from "vitest";

import { createKeyedInFlight } from "@/lib/util/async/keyed-in-flight";

describe("createKeyedInFlight", () => {
  it("joins a caller onto the run already pending for its key", async () => {
    const inFlight = createKeyedInFlight<string, void>();
    const gate = Promise.withResolvers<void>();
    let starts = 0;
    function start() {
      starts += 1;
      return gate.promise;
    }

    const first = inFlight.join({
      key: "a",
      start
    });
    const second = inFlight.join({
      key: "a",
      start
    });
    gate.resolve();
    await Promise.all([first, second]);

    expect(starts).toBe(1);
  });

  it("starts a fresh run once the previous one settled", async () => {
    const inFlight = createKeyedInFlight<string, void>();
    let starts = 0;
    async function start() {
      starts += 1;
    }

    await inFlight.join({
      key: "a",
      start
    });
    await inFlight.join({
      key: "a",
      start
    });

    expect(starts).toBe(2);
  });

  it("keeps a newer run when a forgotten one settles late", async () => {
    const inFlight = createKeyedInFlight<string, void>();
    const stale = Promise.withResolvers<void>();
    const fresh = Promise.withResolvers<void>();
    let starts = 0;
    async function start() {
      starts += 1;
    }

    const first = inFlight.join({
      key: "a",
      start: () => stale.promise
    });
    inFlight.forget("a");
    const second = inFlight.join({
      key: "a",
      start: () => fresh.promise
    });
    stale.resolve();
    await first;
    const joined = inFlight.join({
      key: "a",
      start
    });

    expect(joined).toBe(second);
    expect(starts).toBe(0);
    fresh.resolve();
    await second;
  });
});
