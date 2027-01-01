import { describe, expect, it, vi } from "vitest";

import { syncLatest } from "@/lib/util/async/sync-latest";

function heldSends() {
  const sent: string[] = [];
  const finishes: (() => void)[] = [];
  const sync = syncLatest(async (value: string) => {
    sent.push(value);
    await new Promise<void>(resolve => {
      finishes.push(resolve);
    });
  });
  return {
    sync,
    sent,
    finishes
  };
}

describe("syncLatest", () => {
  it("keeps one send in flight and follows it with only the newest value", async () => {
    const fake = heldSends();
    fake.sync.push("a");
    await vi.waitFor(() => expect(fake.sent).toEqual(["a"]));
    fake.sync.push("b");
    fake.sync.push("c");
    fake.finishes[0]();
    await vi.waitFor(() => expect(fake.sent).toEqual(["a", "c"]));
    fake.finishes[1]();
  });

  it("sends nothing for a value withdrawn before its turn", async () => {
    const fake = heldSends();
    const withdraw = fake.sync.push("a");
    withdraw();
    await Promise.resolve();
    expect(fake.sent).toEqual([]);
  });

  it("keeps a newer value when an older push is withdrawn", async () => {
    const fake = heldSends();
    const withdrawOlder = fake.sync.push("a");
    fake.sync.push("b");
    withdrawOlder();
    await vi.waitFor(() => expect(fake.sent).toEqual(["b"]));
    fake.finishes[0]();
  });
});
