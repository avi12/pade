import { afterEach, describe, expect, it, vi } from "vitest";

import type * as messagingModule from "@/lib/ipc/messaging";
import {
  forgetSession,
  rekeySession,
  restoreSessionState,
  savedSessionState
} from "@/lib/session/lifecycle/session-scope";
import { sessionLabel, setSessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
import {
  isNaming,
  isNamingUnavailable,
  namingReturnText,
  resetNaming,
  setNaming,
  toggleNaming
} from "@/lib/stores/session/sessionNaming.svelte";
import { setSessionStatus } from "@/lib/stores/session/sessions.svelte";
import { SessionStatus } from "@/lib/types/agent";

const mocks = vi.hoisted(() => {
  const pauses: { returnsAt: number }[] = [];
  const sent: string[] = [];
  const state: {
    pauses: typeof pauses;
    sent: string[];
    replyKind: string;
    nameGate: Promise<void> | null;
  } = {
    pauses,
    sent,
    replyKind: "named",
    nameGate: null
  };
  return state;
});

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: vi.fn(async (command: string) => {
    mocks.sent.push(command);

    if (command === "session_naming_pause") {
      return mocks.pauses.at(-1) ?? null;
    }

    if (command === "session_user_prompts") {
      return [
        {
          askedAt: "2026-12-05T10:00:00Z",
          text: "fix the build"
        }
      ];
    }

    await mocks.nameGate;
    const isSpent = mocks.replyKind === "allowanceSpent";
    if (isSpent) {
      mocks.pauses.push({ returnsAt: Date.UTC(2026, 9, 22) });
    }

    return {
      kind: mocks.replyKind,
      name: "fix-the-build"
    };
  })
}));
vi.mock("@/lib/stores/usage/pacingPause.svelte", () => ({ pacingPause: () => null }));

afterEach(() => {
  forgetSession("a");
  forgetSession("b");
});

describe("session naming", () => {
  it("keeps a hand-toggled ✦ across a reload or a hand-off", () => {
    setNaming({
      id: "a",
      agent: "claude",
      isOn: true
    });
    const saved = savedSessionState("a");
    forgetSession("a");
    expect(isNaming("a")).toBe(false);

    restoreSessionState({
      id: "a",
      saved
    });

    expect(saved.naming).toEqual({ agent: "claude" });
    expect(isNaming("a")).toBe(true);
  });

  it("saves nothing while naming is off", () => {
    expect(savedSessionState("a").naming).toBeUndefined();
  });

  it("follows a restart to the new id", () => {
    setNaming({
      id: "a",
      agent: "claude",
      isOn: true
    });

    rekeySession({
      fromId: "a",
      toId: "b"
    });

    expect(isNaming("a")).toBe(false);
    expect(isNaming("b")).toBe(true);
    expect(savedSessionState("b").naming).toEqual({ agent: "claude" });
  });

  it("takes back a choice saved as the bare agent command", () => {
    restoreSessionState({
      id: "a",
      saved: {
        naming: "claude"
      }
    });

    expect(isNaming("a")).toBe(true);
  });
});

describe("a named session", () => {
  it("spends a chat only when the ✦ is turned on by hand", async () => {
    setSessionLabel({
      id: "b",
      label: "fix-the-build"
    });
    setSessionStatus({
      id: "b",
      status: SessionStatus.enum.working
    });
    setNaming({
      id: "b",
      agent: "claude",
      conversationId: "conversation",
      isOn: true
    });
    await vi.waitFor(() => expect(mocks.sent).toContain("session_user_prompts"));
    expect(mocks.sent).not.toContain("session_generate_name");

    setNaming({
      id: "b",
      agent: "claude",
      isOn: false
    });
    await toggleNaming({
      id: "b",
      agent: "claude",
      conversationId: "conversation"
    });

    expect(mocks.sent).toContain("session_generate_name");
  });
});

describe("an unusable reply", () => {
  it("is kept, so a reload doesn't spend another chat", async () => {
    mocks.replyKind = "unusable";
    setSessionStatus({
      id: "b",
      status: SessionStatus.enum.working
    });

    setNaming({
      id: "b",
      agent: "claude",
      conversationId: "conversation",
      isOn: true
    });

    await vi.waitFor(() =>
      expect(savedSessionState("b").naming).toMatchObject({
        basis: {
          isUnusable: true
        }
      })
    );
    expect(sessionLabel("b")).toBeUndefined();
    mocks.replyKind = "named";
  });
});

describe("a name that lands after the conversation started over", () => {
  it("is dropped, so the fresh conversation keeps no label from the old one", async () => {
    mocks.sent.length = 0;
    const gate = Promise.withResolvers<void>();
    mocks.nameGate = gate.promise;
    setSessionStatus({
      id: "a",
      status: SessionStatus.enum.working
    });
    const naming = toggleNaming({
      id: "a",
      agent: "claude",
      conversationId: "conversation"
    });
    await vi.waitFor(() => expect(mocks.sent).toContain("session_generate_name"));

    resetNaming("a");
    gate.resolve();
    mocks.nameGate = null;
    await naming;

    expect(sessionLabel("a")).toBeUndefined();
  });
});

describe("Copilot's free chats used up", () => {
  it("switches naming off and shows the agent's name, keeping the choice", async () => {
    mocks.replyKind = "allowanceSpent";
    setSessionStatus({
      id: "a",
      status: SessionStatus.enum.working
    });

    setNaming({
      id: "a",
      agent: "claude",
      isOn: true
    });

    await vi.waitFor(() => expect(isNamingUnavailable()).toBe(true));
    expect(sessionLabel("a")).toBeUndefined();
    expect(isNamingUnavailable()).toBe(true);
    expect(namingReturnText()).toBe(
      `until ${new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(Date.UTC(2026, 9, 22))}`
    );
    expect(isNaming("a")).toBe(true);
  });
});
