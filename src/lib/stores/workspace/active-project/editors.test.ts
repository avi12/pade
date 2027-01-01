import { describe, expect, it, vi } from "vitest";

import type * as messagingModule from "@/lib/ipc/messaging";
import { sendMessage } from "@/lib/ipc/messaging";
import { editorsFor, invalidateEditors, refreshEditors } from "@/lib/stores/workspace/active-project/editors.svelte";
import type { Ide } from "@/lib/types/editor";

const PROJECT = "C:\\repositories\\avi\\pade";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn()
  };
});

vi.mock("@/lib/settings/settings-requests", () => ({ sendSettingsMessage: vi.fn() }));

function editor(id: string) {
  const ide: Ide = {
    id,
    label: id,
    command: id,
    terminal: false,
    chosen: false
  };
  return ide;
}

describe("refreshEditors", () => {
  it("coalesces callers onto one census", async () => {
    vi.mocked(sendMessage).mockResolvedValueOnce([editor("code")]);
    const first = refreshEditors(PROJECT);
    const second = refreshEditors(PROJECT);
    expect(second).toBe(first);
    await first;
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(editorsFor(PROJECT).map(ide => ide.id)).toEqual(["code"]);
  });

  it("drops a census started before an invalidation", async () => {
    const stale = Promise.withResolvers<Ide[]>();
    const fresh = Promise.withResolvers<Ide[]>();
    vi.mocked(sendMessage)
      .mockImplementationOnce(async () => stale.promise)
      .mockImplementationOnce(async () => fresh.promise);

    const staleRefresh = refreshEditors(PROJECT);
    invalidateEditors(PROJECT);
    const freshRefresh = refreshEditors(PROJECT);
    expect(freshRefresh).not.toBe(staleRefresh);

    fresh.resolve([editor("rider")]);
    await freshRefresh;
    stale.resolve([editor("webstorm")]);
    await staleRefresh;

    expect(editorsFor(PROJECT).map(ide => ide.id)).toEqual(["rider"]);
  });
});
