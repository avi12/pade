import { describe, expect, it, vi } from "vitest";

import { followIdeBridge, publishIdeBridge } from "@/lib/ide/ideBridge.svelte";
import type * as messagingModule from "@/lib/ipc/messaging";

const { published, finishers } = vi.hoisted(() => {
  const published: string[] = [];
  const finishers: (() => void)[] = [];
  return {
    published,
    finishers
  };
});

// The bridge keeps its opened folders in browser storage, which Node lacks.
vi.mock("@/lib/ide/opened-folders", () => ({
  loadOpenedFolders: () => [],
  rememberOpenedFolder: vi.fn()
}));

vi.mock("svelte", () => ({
  onMount: vi.fn(),
  onDestroy: vi.fn(),
  untrack: <T>(read: () => T) => read()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(
      (_command: string, { project }: { project: string }) =>
        new Promise<void>(resolve => {
          published.push(project);
          finishers.push(resolve);
        })
    )
  };
});

const FOLDERS = ["C:\\work\\one", "C:\\work\\two"];

function sessionIn(folder: string) {
  return {
    id: folder,
    agent: {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      reordersBidi: true
    },
    project: folder
  };
}

describe("publishIdeBridge", () => {
  it("holds a publish back until the one queued before it has landed", async () => {
    followIdeBridge({
      sessions: FOLDERS.map(sessionIn),
      activeSession: undefined
    });
    const first = publishIdeBridge(FOLDERS[0]);
    const second = publishIdeBridge(FOLDERS[1]);
    await vi.waitFor(() => expect(published).toEqual([FOLDERS[0]]));
    finishers[0]();
    await first;
    await vi.waitFor(() => expect(published).toEqual(FOLDERS));
    finishers[1]();
    await second;
  });
});
