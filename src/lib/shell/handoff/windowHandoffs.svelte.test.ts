import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { closeWindow } from "@/lib/ipc/platform";
import { HandoffKind, handoffPayload } from "@/lib/shell/handoff/window-handoff";
import { createWindowHandoffs } from "@/lib/shell/handoff/windowHandoffs.svelte";
import type { AgentSession } from "@/lib/types/agent";
import { z } from "@/lib/zod";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(),
    onMessage: vi.fn(() => fakeSubscription())
  };
});
vi.mock("@/lib/ipc/platform", () => ({ closeWindow: vi.fn(async () => undefined) }));
vi.mock("@/lib/stores/ui/toast.svelte", () => ({ showToast: vi.fn() }));

const PROJECT = "C:\\repositories\\pade";
const HAND_OFF_CALL = z.tuple([z.string(), z.object({ sessions: z.array(z.string()) })]);
const AGENT = {
  id: "claude",
  label: "Claude Code",
  command: "claude",
  reordersBidi: false
};

function session(id: string) {
  const live: AgentSession = {
    id,
    agent: AGENT,
    project: PROJECT,
    args: []
  };
  return live;
}

function fakeHandoffs() {
  const sessions: AgentSession[] = [];
  const joined: string[] = [];
  const handoffs = createWindowHandoffs({
    windowSessions: {
      activeId: null,
      adopt: vi.fn(),
      release(ids) {
        const kept = sessions.filter(candidate => !ids.includes(candidate.id));
        sessions.splice(0, sessions.length, ...kept);
      },
      get sessions() {
        return sessions;
      }
    },
    async joinProject(target) {
      joined.push(target.path);
      await Promise.resolve();
    },
    openWorkspace: vi.fn(async () => undefined),
    onEmptiedByMove: vi.fn()
  });
  return {
    handoffs,
    sessions,
    joined
  };
}

describe("createWindowHandoffs", () => {
  it("takes overlapping hand-off requests one after the other", async () => {
    const chat = handoffPayload({
      kind: HandoffKind.enum.chat,
      project: PROJECT,
      chatId: "a"
    });
    const parked = [[chat], []];
    const answers: (() => void)[] = [];
    vi.mocked(sendMessage).mockImplementation(async (...call) => {
      const [command] = call;
      if (command !== Command.WINDOW_TAKE_HANDOFFS) {
        throw new Error(`unexpected command ${command}`);
      }

      await new Promise<void>(resolve => {
        answers.push(resolve);
      });
      return parked.shift() ?? [];
    });
    const fake = fakeHandoffs();
    const first = fake.handoffs.takeHandoffs();
    const second = fake.handoffs.takeHandoffs();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(fake.joined).toEqual([PROJECT]);
    answers[1]();
    expect(await Promise.all([first, second])).toEqual([true, false]);
  });

  it("moves a session opened during a merge too, before closing", async () => {
    const fake = fakeHandoffs();
    fake.sessions.push(session("a"));
    const moved: string[][] = [];
    vi.mocked(sendMessage).mockImplementation(async (...call) => {
      const [command, request] = HAND_OFF_CALL.parse(call);
      if (command !== Command.WINDOW_HAND_OFF) {
        throw new Error(`unexpected command ${command}`);
      }

      moved.push(request.sessions);
      const isFirstMove = moved.length === 1;

      if (isFirstMove) {
        fake.sessions.push(session("late"));
      }

      return true;
    });
    await fake.handoffs.mergeInto("main");
    expect(moved).toEqual([["a"], ["late"]]);
    expect(fake.sessions).toEqual([]);
    expect(closeWindow).toHaveBeenCalledOnce();
  });
});
