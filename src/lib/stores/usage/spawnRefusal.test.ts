import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSession } from "@/lib/types/agent";

const refusals: { at: number | null } = vi.hoisted(() => ({
  at: null
}));
const submitted: string[] = vi.hoisted(() => []);

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_PACING_SPAWN_REFUSED: "agent_pacing_spawn_refused"
  },
  sendMessage: async () => refusals.at
}));
vi.mock("@/lib/agent/submit-prompt", () => ({
  async submitPastedPrompt({ id }: { id: string }) {
    submitted.push(id);
  }
}));

const { carryOnAfterSpawnRefusals } = await import("@/lib/stores/usage/spawnRefusal.svelte");

const SESSION: Pick<AgentSession, "id" | "conversationId"> = {
  id: "a",
  conversationId: "conversation-a"
};

async function scanWith({ isWorking, isPaused = false }: { isWorking: boolean; isPaused?: boolean }) {
  await carryOnAfterSpawnRefusals({
    sessions: [SESSION],
    isWorking: () => isWorking,
    isPaused: () => isPaused
  });
}

describe("carryOnAfterSpawnRefusals", () => {
  beforeEach(() => {
    submitted.length = 0;
    refusals.at = null;
  });

  it("tells an agent whose turn ended after a refused spawn to carry on, once", async () => {
    await scanWith({ isWorking: true });
    refusals.at = Date.now();
    await scanWith({ isWorking: false });
    await scanWith({ isWorking: false });
    expect(submitted).toEqual(["a"]);
  });

  it("leaves a turn with no refusal alone", async () => {
    await scanWith({ isWorking: true });
    await scanWith({ isWorking: false });
    expect(submitted).toEqual([]);
  });

  it("leaves a session pacing paused alone", async () => {
    await scanWith({ isWorking: true });
    refusals.at = Date.now();
    await scanWith({
      isWorking: false,
      isPaused: true
    });
    expect(submitted).toEqual([]);
  });
});
