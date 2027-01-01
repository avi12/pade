import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import type * as messagingModule from "@/lib/ipc/messaging";
import { Command, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { appUpdate, checkForUpdate, watchAppUpdate } from "@/lib/stores/update/appUpdate.svelte";
import { Updater } from "@/lib/types/update";
import type { UpdateStatus } from "@/lib/types/update";

type Handler = (message: { data: unknown }) => unknown;

const announce = vi.hoisted(() => {
  const handlers: Handler[] = [];
  return { handlers };
});

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  onMessage: vi.fn((_type: string, handler: (message: { data: unknown }) => unknown) => {
    announce.handlers.push(handler);
    return fakeSubscription();
  }),
  sendMessage: vi.fn()
}));

vi.mock("@/lib/stores/ui/toast.svelte", () => ({ showToast: vi.fn() }));

describe("appUpdate", () => {
  it("keeps an announced release over an older check that answers after it", async () => {
    const current: UpdateStatus = {
      current: "1.0.0",
      newer: null,
      updater: Updater.enum.windows
    };
    const announced: UpdateStatus = {
      ...current,
      newer: {
        version: "1.1.0",
        releaseUrl: "https://example.com/release"
      }
    };
    vi.mocked(sendMessage).mockResolvedValueOnce(current);
    await watchAppUpdate();
    expect(onMessage).toHaveBeenCalledTimes(1);

    const check = Promise.withResolvers<UpdateStatus>();
    vi.mocked(sendMessage).mockImplementationOnce(async command => {
      expect(command).toBe(Command.UPDATE_CHECK);
      return check.promise;
    });
    const checking = checkForUpdate();
    await announce.handlers[0]?.({ data: announced });
    check.resolve(current);
    await checking;

    expect(appUpdate.status).toBe(announced);
  });
});
