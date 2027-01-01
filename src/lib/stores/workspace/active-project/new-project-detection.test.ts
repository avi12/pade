import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import type * as messagingModule from "@/lib/ipc/messaging";
import { onMessage } from "@/lib/ipc/messaging";
import {
  disposeNewProjectDetection,
  initNewProjectDetection
} from "@/lib/stores/workspace/active-project/new-project-detection";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    onMessage: vi.fn(() => fakeSubscription())
  };
});

vi.mock("@/lib/stores/workspace/active-project/editors.svelte", () => ({
  invalidateEditors: vi.fn(),
  refreshEditors: vi.fn()
}));

vi.mock("@/lib/stores/workspace/project-rows/projectKinds.svelte", () => ({ refreshProjectKind: vi.fn() }));

describe("initNewProjectDetection", () => {
  it("registers one listener when two initializers race", async () => {
    await Promise.all([initNewProjectDetection(), initNewProjectDetection()]);
    expect(onMessage).toHaveBeenCalledTimes(1);
    disposeNewProjectDetection();
  });

  it("stops a listener whose registration failed, so a later init retries", async () => {
    const stop = vi.fn();
    const refused = Object.assign(stop, {
      async ready() {
        throw new Error("refused");
      }
    });
    vi.mocked(onMessage).mockClear().mockReturnValueOnce(refused);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await initNewProjectDetection();
    expect(stop).toHaveBeenCalledTimes(1);
    await initNewProjectDetection();
    expect(onMessage).toHaveBeenCalledTimes(2);
    disposeNewProjectDetection();
  });
});
