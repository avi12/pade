import { describe, expect, it, vi } from "vitest";

import { saveChatRegistry } from "@/lib/session/chats/chat-registry";
import type * as chatRegistryModule from "@/lib/session/chats/chat-registry";
import { createLiveChatSync } from "@/lib/shell/app/liveChatSync.svelte";
import type { AgentSession } from "@/lib/types/agent";

vi.mock("@/lib/session/chats/chat-registry", async importOriginal => {
  const chatRegistry = await importOriginal<typeof chatRegistryModule>();
  return {
    ...chatRegistry,
    loadChatRegistry: () => ({
      chats: [],
      activeChatByProject: {},
      lastProject: ""
    }),
    saveChatRegistry: vi.fn()
  };
});
vi.mock("@/lib/stores/session/sessionLabels.svelte", () => ({ sessionLabel: () => undefined }));

const PROJECT = "C:\\repositories\\pade";

function session(id: string) {
  const live: AgentSession = {
    id,
    agent: {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      reordersBidi: false
    },
    project: PROJECT,
    args: []
  };
  return live;
}

function followed(sessions: AgentSession[]) {
  const sync = createLiveChatSync();
  sync.followSessions({
    windowSessions: {
      activeId: sessions[0]?.id ?? null,
      get sessions() {
        return sessions;
      }
    },
    activeProject: () => PROJECT
  });
  return sync;
}

function chatIds(sync: ReturnType<typeof createLiveChatSync>) {
  return sync.registry.chats.map(chat => chat.id).toSorted();
}

describe("createLiveChatSync", () => {
  it("derives the live sessions into the registry", () => {
    const sync = followed([session("a")]);
    expect(chatIds(sync)).toEqual(["a"]);
  });

  it("keeps a chat that left the live set until it is forgotten", () => {
    const sessions = [session("a"), session("b")];
    const sync = followed(sessions);
    expect(chatIds(sync)).toEqual(["a", "b"]);
    sessions.pop();
    expect(chatIds(sync)).toEqual(["a", "b"]);

    sync.forgetChat({
      project: PROJECT,
      chatId: "b"
    });
    expect(chatIds(sync)).toEqual(["a"]);
    expect(saveChatRegistry).toHaveBeenCalled();
  });
});
