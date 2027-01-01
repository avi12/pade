import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import type * as messagingModule from "@/lib/ipc/messaging";
import { onMessage } from "@/lib/ipc/messaging";
import { ensureRunnerListeners } from "@/lib/stores/tasks/runners.svelte";

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  onMessage: vi.fn(() => fakeSubscription()),
  sendMessage: vi.fn()
}));

describe("ensureRunnerListeners", () => {
  it("stops every listener when one is refused, and subscribes again on the next call", async () => {
    const stopData = vi.fn();
    const stopExit = vi.fn();
    vi.mocked(onMessage)
      .mockReturnValueOnce(fakeSubscription(stopData))
      .mockReturnValueOnce(
        Object.assign(stopExit, {
          async ready() {
            throw new Error("refused");
          }
        })
      );

    await expect(ensureRunnerListeners()).rejects.toThrow("refused");
    expect(stopData).toHaveBeenCalledTimes(1);
    expect(stopExit).toHaveBeenCalledTimes(1);

    await ensureRunnerListeners();
    await ensureRunnerListeners();
    expect(onMessage).toHaveBeenCalledTimes(4);
  });
});
