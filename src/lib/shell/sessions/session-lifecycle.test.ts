import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendMessage } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { closeAllGracefully, closeSessions, restartSessions } from "@/lib/shell/sessions/session-lifecycle";
import { SessionState } from "@/lib/shell/sessions/sessionState.svelte";
import { whenSessionIdle } from "@/lib/stores/session/sessions.svelte";
import type { Agent } from "@/lib/types/agent";
import { z } from "@/lib/zod";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async () => undefined)
  };
});
vi.mock("@/lib/session/lifecycle/session-scope", () => ({
  forgetSession: vi.fn(),
  rekeySession: vi.fn()
}));
vi.mock("@/lib/stores/session/pendingPrompts.svelte", () => ({ setPendingPrompt: vi.fn() }));
vi.mock("@/lib/stores/session/sessionNaming.svelte", () => ({ setNaming: vi.fn() }));
vi.mock("@/lib/stores/session/sessions.svelte", () => ({
  isSessionIdle: () => true,
  whenSessionIdle: vi.fn(async () => undefined)
}));
vi.mock("@/lib/stores/ui/toast.svelte", () => ({ showToast: vi.fn() }));

const PROJECT = "C:\\work\\one";
const AGENT: Agent = {
  id: "claude",
  label: "Claude",
  command: "claude",
  reordersBidi: false
};
const KILL_ARGUMENTS = z.tuple([z.object({ id: z.string() })]);

function layoutWith(ids: readonly string[]) {
  const layout = new SessionState();
  layout.assign({
    sessions: ids.map(id => ({
      id,
      agent: AGENT,
      project: PROJECT,
      args: []
    })),
    paneIds: ids.slice(0, 1),
    activeId: ids[0] ?? null
  });
  return layout;
}

function failKillOf(failingId: string) {
  vi.mocked(sendMessage).mockImplementation(async (_command, ...data) => {
    const [{ id }] = KILL_ARGUMENTS.parse(data);
    if (id === failingId) {
      throw new Error("kill failed");
    }
  });
}

function host() {
  return {
    animateIn: vi.fn(),
    onLaunched: vi.fn(),
    onRetired: vi.fn(),
    onEmptied: vi.fn()
  };
}

beforeEach(() => {
  vi.mocked(sendMessage).mockReset();
  vi.mocked(sendMessage).mockResolvedValue(undefined);
});

describe("closeSessions", () => {
  it("detaches every session even when one kill fails, then reports it", async () => {
    failKillOf("a");
    const layout = layoutWith(["a", "b"]);
    await expect(
      closeSessions({
        layout,
        ids: ["a", "b"]
      })
    ).rejects.toThrow("kill failed");
    expect(layout.sessions).toEqual([]);
  });
});

describe("closeAllGracefully", () => {
  it("leaves a tab opened during the wait running", async () => {
    let finishWait: (() => void) | undefined;
    vi.mocked(whenSessionIdle).mockImplementationOnce(
      async () =>
        await new Promise<void>(resolve => {
          finishWait = resolve;
        })
    );
    const layout = layoutWith(["a"]);
    const leaving = closeAllGracefully(layout);
    await vi.waitFor(() => expect(finishWait).toBeDefined());
    layout.sessions.push({
      id: "late",
      agent: AGENT,
      project: PROJECT,
      args: []
    });
    finishWait?.();
    await leaving;
    expect(layout.sessions.map(session => session.id)).toEqual(["late"]);
  });
});

describe("restartSessions", () => {
  it("re-keys the killed targets and keeps the one whose kill failed", async () => {
    failKillOf("a");
    const layout = layoutWith(["a", "b"]);
    const [first, second] = layout.sessions;
    await expect(
      restartSessions({
        context: {
          layout,
          host: host(),
          namesWithAi: () => false,
          seedNaming: vi.fn()
        },
        targets: [first, second]
      })
    ).rejects.toThrow("kill failed");
    const ids = layout.sessions.map(session => session.id);
    expect(ids[0]).toBe("a");
    expect(ids[1]).not.toBe("b");
    expect(layout.closingByHand.size).toBe(0);
  });
});
