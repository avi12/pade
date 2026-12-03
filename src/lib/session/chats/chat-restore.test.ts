import { describe, expect, it, vi } from "vitest";

import { sendMessage } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import type { StoredChatRegistry } from "@/lib/session/chats/chat-registry";
import { restoreProjectChats, shouldStartFreshChat } from "@/lib/session/chats/chat-restore";
import type { ChatRestoreHost } from "@/lib/session/chats/chat-restore";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async () => ["resume", "conversation-a"])
  };
});

const PROJECT = "C:\\repositories\\pade";
const AGENT = {
  id: "claude",
  label: "Claude Code",
  command: "claude",
  reordersBidi: false
};

function registry() {
  return {
    chats: [
      {
        id: "a",
        project: PROJECT,
        agent: AGENT,
        label: "Fix the sidebar",
        conversationId: "conversation-a",
        updatedAt: 1
      }
    ],
    activeChatByProject: {
      [PROJECT]: "a"
    },
    lastProject: PROJECT
  };
}

function host(chats: StoredChatRegistry) {
  const launched: string[] = [];
  const labels: {
    id: string;
    label: string;
  }[] = [];
  const selected: string[] = [];
  const restoreHost: ChatRestoreHost = {
    registry: chats,
    agents: [AGENT],
    launch(options) {
      launched.push(options.sessionId);
      return options.sessionId;
    },
    select: id => selected.push(id),
    isOpen: id => launched.includes(id),
    setLabel: target => labels.push(target)
  };
  return {
    restoreHost,
    launched,
    labels,
    selected
  };
}

describe("shouldStartFreshChat", () => {
  it("starts fresh only for a prompt, an explicit ask, or nothing restored", () => {
    expect(
      shouldStartFreshChat({
        shouldStartNewChat: false,
        hasRestoredChats: true
      })
    ).toBe(false);
    expect(
      shouldStartFreshChat({
        initialPrompt: "build it",
        shouldStartNewChat: false,
        hasRestoredChats: true
      })
    ).toBe(true);
    expect(
      shouldStartFreshChat({
        shouldStartNewChat: true,
        hasRestoredChats: true
      })
    ).toBe(true);
    expect(
      shouldStartFreshChat({
        shouldStartNewChat: false,
        hasRestoredChats: false
      })
    ).toBe(true);
  });
});

describe("restoreProjectChats", () => {
  it("relaunches each chat on its conversation and focuses the last active one", async () => {
    const fake = host(registry());
    const restored = await restoreProjectChats({
      host: fake.restoreHost,
      project: PROJECT
    });
    expect(restored).toBe(true);
    expect(fake.launched).toEqual(["a"]);
    expect(fake.labels).toEqual([
      {
        id: "a",
        label: "Fix the sidebar"
      }
    ]);
    expect(fake.selected).toEqual(["a"]);
  });

  it("looks chats up together and still launches them in their stored order", async () => {
    const stored = registry();
    stored.chats.push({
      ...stored.chats[0],
      id: "b",
      conversationId: "conversation-b"
    });
    const answers: ((resumeArguments: string[]) => void)[] = [];
    async function holdAnswer() {
      return await new Promise<string[]>(resolve => {
        answers.push(resolve);
      });
    }

    vi.mocked(sendMessage).mockImplementationOnce(holdAnswer).mockImplementationOnce(holdAnswer);
    const fake = host(stored);
    const restoring = restoreProjectChats({
      host: fake.restoreHost,
      project: PROJECT
    });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]([]);
    answers[0]([]);
    await restoring;
    expect(fake.launched).toEqual(["a", "b"]);
  });

  it("still restores a chat whose resume lookup failed, and the ones after it", async () => {
    const stored = registry();
    stored.chats.push({
      ...stored.chats[0],
      id: "b"
    });
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("no transcript"));
    const fake = host(stored);
    await restoreProjectChats({
      host: fake.restoreHost,
      project: PROJECT
    });
    expect(fake.launched).toEqual(["a", "b"]);
  });

  it("focuses the picked chat over the last active one", async () => {
    const fake = host(registry());
    await restoreProjectChats({
      host: fake.restoreHost,
      project: PROJECT,
      chatId: "a"
    });
    expect(fake.selected).toEqual(["a"]);
  });

  it("restores nothing for a project with no chats", async () => {
    const fake = host({
      chats: [],
      activeChatByProject: {},
      lastProject: ""
    });
    const restored = await restoreProjectChats({
      host: fake.restoreHost,
      project: PROJECT
    });
    expect(restored).toBe(false);
    expect(fake.launched).toEqual([]);
  });
});
