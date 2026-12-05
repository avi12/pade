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
  setNaming
} from "@/lib/stores/session/sessionNaming.svelte";
import { setSessionStatus } from "@/lib/stores/session/sessions.svelte";
import { SessionStatus } from "@/lib/types/agent";

const mocks = vi.hoisted((): { pause: { returnsAt: number } | null } => ({ pause: null }));

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: vi.fn(async (command: string) => {
    if (command === "session_naming_pause") {
      return mocks.pause;
    }

    mocks.pause = { returnsAt: Date.UTC(2026, 9, 22) };
    return { kind: "allowanceSpent" };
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

    expect(saved.naming).toBe("claude");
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
    expect(savedSessionState("b").naming).toBe("claude");
  });
});

describe("Copilot's free chats used up", () => {
  it("switches naming off and shows the agent's name, keeping the choice", async () => {
    setSessionLabel({
      id: "a",
      label: "fix-the-build"
    });
    setSessionStatus({
      id: "a",
      status: SessionStatus.enum.working
    });

    setNaming({
      id: "a",
      agent: "claude",
      isOn: true
    });

    await vi.waitFor(() => expect(sessionLabel("a")).toBeUndefined());
    expect(isNamingUnavailable()).toBe(true);
    expect(namingReturnText()).toBe(
      `until ${new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(Date.UTC(2026, 9, 22))}`
    );
    expect(isNaming("a")).toBe(true);
  });
});
