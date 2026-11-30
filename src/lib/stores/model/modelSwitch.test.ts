import { describe, expect, it, vi } from "vitest";

import type { AgentSession } from "@/lib/types/agent";

const switching: { finish: () => void } = vi.hoisted(() => ({
  finish: () => undefined
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_APPLY_MODEL: "agent_apply_model"
  },
  async sendMessage() {
    await new Promise<void>(resolve => {
      switching.finish = resolve;
    });
    return "applied";
  }
}));

const { createModelSwitcher, isModelSwitchApplying, whenModelSwitchApplied } =
  await import("@/lib/stores/model/modelSwitch.svelte");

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
    const request = switcher().request({
      session: SESSION,
      choice: {
        effort: "medium"
      }
    });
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
