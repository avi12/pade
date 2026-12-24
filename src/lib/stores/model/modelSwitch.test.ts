import { describe, expect, it, vi } from "vitest";

import { SessionStatus } from "@/lib/types/agent";
import type { AgentSession } from "@/lib/types/agent";

const switching: {
  finish: () => void;
  outcome: string;
} = vi.hoisted(() => ({
  finish: () => undefined,
  outcome: "applied"
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_APPLY_MODEL: "agent_apply_model"
  },
  async sendMessage() {
    await new Promise<void>(resolve => {
      switching.finish = resolve;
    });
    return switching.outcome;
  }
}));

const { createModelSwitcher, isModelSwitchApplying, whenModelSwitchApplied } =
  await import("@/lib/stores/model/modelSwitch.svelte");
const { setSessionStatus } = await import("@/lib/stores/session/sessions.svelte");

const SESSION: AgentSession = {
  id: "a",
  project: "C:/project",
  conversationId: "conversation-a",
  agent: {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    reordersBidi: false
  },
  modelChoice: {}
};

function switcher() {
  return createModelSwitcher({
    isHandingOff: () => false,
    rememberChoice: () => undefined,
    relaunch: async () => undefined,
    isOpen: () => true,
    report: () => undefined
  });
}

describe("whenModelSwitchApplied", () => {
  it("resolves at once with no switch applying", async () => {
    await expect(whenModelSwitchApplied("idle")).resolves.toBeUndefined();
  });

  it("waits for a switch that is applying, and resolves when it lands", async () => {
    setSessionStatus({
      id: "a",
      status: SessionStatus.enum.ready
    });
    const request = switcher().request({
      session: SESSION,
      choice: {
        effort: "medium"
      }
    });
    await Promise.resolve();
    expect(isModelSwitchApplying("a")).toBe(true);

    let isApplied = false;
    const waiting = whenModelSwitchApplied("a").then(() => {
      isApplied = true;
    });
    await Promise.resolve();
    expect(isApplied).toBe(false);

    switching.finish();
    await request;
    await waiting;
    expect(isApplied).toBe(true);
    expect(isModelSwitchApplying("a")).toBe(false);
  });
});

describe("a switch requested while the session starts up", () => {
  it("is remembered at once and typed only once the agent takes input", async () => {
    const remembered: unknown[] = [];
    const session = {
      ...SESSION,
      id: "b"
    };
    const request = createModelSwitcher({
      isHandingOff: () => false,
      rememberChoice: ({ choice }) => remembered.push(choice),
      relaunch: async () => undefined,
      isOpen: () => true,
      report: () => undefined
    }).request({
      session,
      choice: {
        model: "claude-opus-5-5"
      }
    });
    await Promise.resolve();
    expect(remembered).toEqual([
      {
        model: "claude-opus-5-5"
      }
    ]);
    expect(isModelSwitchApplying("b")).toBe(false);

    setSessionStatus({
      id: "b",
      status: SessionStatus.enum.working
    });
    await Promise.resolve();
    expect(isModelSwitchApplying("b")).toBe(true);
    switching.finish();
    await request;
    expect(isModelSwitchApplying("b")).toBe(false);
  });
});

describe("a switch for an agent that can't resume its chat", () => {
  it("never relaunches the session, and says the pick waits", async () => {
    const relaunched: string[] = [];
    const reports: string[] = [];
    const session = {
      ...SESSION,
      id: "c",
      agent: {
        ...SESSION.agent,
        label: "Grok Build",
        command: "grok"
      }
    };
    setSessionStatus({
      id: "c",
      status: SessionStatus.enum.ready
    });
    switching.outcome = "nextLaunch";
    const request = createModelSwitcher({
      isHandingOff: () => false,
      rememberChoice: () => undefined,
      async relaunch(id) {
        relaunched.push(id);
      },
      isOpen: () => true,
      report: message => reports.push(message)
    }).request({
      session,
      choice: {
        model: "grok-4.6"
      }
    });
    await Promise.resolve();
    switching.finish();
    await request;
    switching.outcome = "applied";

    expect(relaunched).toEqual([]);
    expect(reports).toHaveLength(1);
  });
});
