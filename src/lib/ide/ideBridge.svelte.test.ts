import { describe, expect, it, vi } from "vitest";

import { followIdeBridge, publishIdeBridge } from "@/lib/ide/ideBridge.svelte";
import type * as messagingModule from "@/lib/ipc/messaging";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import type { AgentSession } from "@/lib/types/agent";

const FOLDER = "C:/work/app";

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  onMessage: vi.fn(),
  sendMessage: vi.fn(async () => null)
}));
vi.mock("@/lib/ide/opened-folders", () => ({
  loadOpenedFolders: () => [],
  rememberOpenedFolder() {}
}));
vi.mock("@/lib/ide/ide-bridge-delivery", () => ({ deliverIdeBridgeSubmit: vi.fn() }));

function session(id: string) {
  const agentSession: AgentSession = {
    id,
    project: FOLDER,
    agent: {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      reordersBidi: false
    }
  };
  return agentSession;
}

function publishedIds() {
  return vi
    .mocked(sendMessage)
    .mock.calls.filter(([command]) => command === Command.IDE_BRIDGE_PUBLISH)
    .map(([, data]) => JSON.stringify(data));
}

describe("followIdeBridge", () => {
  it("keeps a failed publish unrecorded, so the next sync offers it again", async () => {
    followIdeBridge({
      sessions: [session("one")],
      activeSession: session("one")
    });

    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("busy"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await publishIdeBridge(FOLDER);
    await publishIdeBridge(FOLDER);
    expect(publishedIds()).toHaveLength(2);
    await publishIdeBridge(FOLDER);
    expect(publishedIds()).toHaveLength(2);
  });
});
