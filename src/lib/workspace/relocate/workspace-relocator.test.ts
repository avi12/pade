import { beforeEach, describe, expect, it, vi } from "vitest";

import { Command } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { createRelocator } from "@/lib/workspace/relocate/workspace-relocate";
import type { RelocateHost } from "@/lib/workspace/relocate/workspace-relocate";

const { backend } = vi.hoisted(() => ({
  backend: vi.fn<(command: string, data?: { conversationId?: string }) => Promise<unknown>>()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: backend
  };
});
vi.mock("@/lib/settings/settings-requests", () => ({ sendSettingsMessage: vi.fn() }));
vi.mock("@/lib/stores/session/sessions.svelte", () => ({ sessionStatus: () => "ready" }));

const SOURCE = "C:\\work\\old";
const DESTINATION = "C:\\work\\new";

function session(id: string) {
  return {
    id,
    agent: {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      reordersBidi: true
    },
    project: SOURCE,
    conversationId: id
  };
}

function host() {
  const relaunched: (string | undefined)[] = [];
  const relocateHost: RelocateHost = {
    sessions: () => [session("a"), session("b")],
    currentProject: () => "",
    markClosing: vi.fn(),
    removeSessions: vi.fn(),
    stopRunners: vi.fn(),
    setCurrentProject: vi.fn(),
    relaunch(options) {
      relaunched.push(options.conversationId);
    }
  };
  return {
    relocateHost,
    relaunched
  };
}

async function moveWorkspace(relocateHost: RelocateHost) {
  return await createRelocator(relocateHost).move({
    from: SOURCE,
    destinationDirectory: "C:\\work"
  });
}

describe("createRelocator", () => {
  beforeEach(() => {
    backend.mockReset();
  });

  it("ends the sessions holding the folder together, before moving it", async () => {
    const calls: string[] = [];
    const kills: (() => void)[] = [];
    backend.mockImplementation(async command => {
      calls.push(command);

      if (command === Command.PTY_KILL) {
        await new Promise<void>(resolve => {
          kills.push(resolve);
        });
      }

      return command === Command.WORKSPACE_MOVE ? DESTINATION : [];
    });
    const fake = host();
    const moving = moveWorkspace(fake.relocateHost);
    await vi.waitFor(() => expect(kills).toHaveLength(2));
    kills[0]();
    expect(calls).not.toContain(Command.WORKSPACE_MOVE);
    kills[1]();
    await moving;
    expect(fake.relaunched).toEqual(["a", "b"]);
  });

  it("brings back the sessions ahead of a failed resume lookup, then reports it", async () => {
    backend.mockImplementation(async (command, data) => {
      const isSecondLookup = command === Command.AGENT_RESUME_ARGS && data?.conversationId === "b";
      if (isSecondLookup) {
        throw new Error("lookup failed");
      }

      return command === Command.WORKSPACE_MOVE ? DESTINATION : [];
    });
    const fake = host();
    await expect(moveWorkspace(fake.relocateHost)).rejects.toThrow("lookup failed");
    expect(fake.relaunched).toEqual(["a"]);
  });

  it("runs a second relocation only once the first has resumed its sessions", async () => {
    const calls: string[] = [];
    const moves: (() => void)[] = [];
    backend.mockImplementation(async command => {
      calls.push(command);

      if (command === Command.WORKSPACE_MOVE) {
        await new Promise<void>(resolve => {
          moves.push(resolve);
        });
        return DESTINATION;
      }

      return [];
    });
    const fake = host();
    const relocator = createRelocator(fake.relocateHost);
    const target = {
      from: SOURCE,
      destinationDirectory: "C:\\work"
    };
    const first = relocator.move(target);
    const second = relocator.move(target);
    await vi.waitFor(() => expect(moves).toHaveLength(1));
    const killsBeforeFirstMove = calls.filter(command => command === Command.PTY_KILL);
    expect(killsBeforeFirstMove).toHaveLength(2);
    moves[0]();
    await vi.waitFor(() => expect(moves).toHaveLength(2));
    expect(fake.relaunched).toEqual(["a", "b"]);
    moves[1]();
    await Promise.all([first, second]);
  });
});
