import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as messagingModule from "@/lib/ipc/messaging";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import type { AgentSession } from "@/lib/types/agent";
import { saveTempWorkspace } from "@/lib/workspace/save/save-temp-workspace";

const calls: string[] = [];
const migration: {
  path: string;
  install: string | null;
} = {
  path: "C:\\Projects\\poll",
  install: null
};

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async (command: string, data: unknown) => {
      if (command === messaging.Command.WORKSPACE_SAVE_MIGRATE) {
        calls.push(`copy ${JSON.stringify(data)}`);
        return migration;
      }

      if (command === messaging.Command.AGENT_RESUME_ARGS) {
        return ["resume", "thread-1"];
      }

      throw new Error(`unexpected command ${command}`);
    })
  };
});

vi.mock("@/lib/settings/settings-requests", async () => {
  const { Command: commandNames } = await import("@/lib/ipc/messaging");
  return {
    sendSettingsMessage: vi.fn(async (command: string, data: { path: string }) => {
      if (command === commandNames.WORKSPACE_DELETE) {
        calls.push(`delete ${data.path}`);
        throw new Error("folder busy");
      }

      throw new Error(`unexpected command ${command}`);
    })
  };
});

vi.mock("@/lib/stores/tasks/runners.svelte", () => ({
  startRunner: vi.fn(async ({ command }: { command: string }) => {
    calls.push(`run ${command}`);
  })
}));

vi.mock("@/lib/stores/agent/handoff/handoff-prompts", () => ({
  successorPrompt: (doc: string) => `continue from ${doc}`
}));

const TEMP = "C:\\Users\\Avi\\AppData\\Roaming\\pade\\workspaces\\temp-1";
const SESSION: AgentSession = {
  id: "a",
  agent: {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    reordersBidi: true
  },
  project: TEMP,
  conversationId: "conversation-a"
};

function host(continuing: AgentSession | undefined) {
  return {
    project: TEMP,
    sessionIds: ["a", "b"],
    continuing,
    writeHandoffDoc: vi.fn(async () => {
      calls.push("handoff");
      return "HANDOFF.md";
    }),
    reroot: vi.fn((path: string) => calls.push(`reroot ${path}`)),
    launch: vi.fn(({ initialPrompt, conversationId, args }: {
      initialPrompt?: string;
      conversationId?: string;
      args?: string[];
    }) => {
      calls.push(`launch ${initialPrompt ?? ""}`.trim());

      if (conversationId) {
        calls.push(`resume ${conversationId} ${args?.join(" ")}`);
      }
    }),
    closeSessions: vi.fn(async (ids: readonly string[]) => {
      calls.push(`close ${ids.join(",")}`);
    })
  };
}

describe("saveTempWorkspace", () => {
  beforeEach(() => {
    calls.length = 0;
    migration.install = null;
  });

  it("hands off, copies, launches the successor, then tears the temp down", async () => {
    await saveTempWorkspace({
      name: "poll",
      host: host(SESSION)
    });
    expect(calls).toEqual([
      "handoff",
      `copy ${JSON.stringify({
        from: TEMP,
        newName: "poll"
      })}`,
      `reroot ${migration.path}`,
      "launch continue from HANDOFF.md",
      "close a,b",
      `delete ${TEMP}`
    ]);
  });

  it("merging skips the handoff and resumes the same conversation in the project", async () => {
    await saveTempWorkspace({
      name: "poll",
      isMerge: true,
      host: host(SESSION)
    });
    expect(calls).toEqual([
      `copy ${JSON.stringify({
        from: TEMP,
        newName: "poll",
        onExisting: "merge"
      })}`,
      `reroot ${migration.path}`,
      "launch",
      "resume conversation-a resume thread-1",
      "close a,b",
      `delete ${TEMP}`
    ]);
  });

  it("installs dependencies when the saved project asks for it", async () => {
    migration.install = "pnpm install";
    await saveTempWorkspace({
      name: "poll",
      host: host(SESSION)
    });
    expect(calls.at(-1)).toBe("run pnpm install");
  });

  it("starts the install without waiting for the temp to be removed", async () => {
    migration.install = "pnpm install";
    const removal: ((reason: Error) => void)[] = [];
    vi.mocked(sendSettingsMessage).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          removal.push(reject);
        })
    );
    const saving = saveTempWorkspace({
      name: "poll",
      host: host(SESSION)
    });
    await vi.waitFor(() => expect(calls.at(-1)).toBe("run pnpm install"));
    removal[0](new Error("folder busy"));
    await saving;
  });

  it("launches nothing without a session to carry on", async () => {
    const saveHost = host(undefined);
    await saveTempWorkspace({
      name: "poll",
      host: saveHost
    });
    expect(saveHost.writeHandoffDoc).not.toHaveBeenCalled();
    expect(saveHost.launch).not.toHaveBeenCalled();
  });
});
