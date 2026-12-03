import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSession } from "@/lib/types/agent";

const refusals: { at: number | null } = vi.hoisted(() => ({
  at: null
}));
const submitted: string[] = vi.hoisted(() => []);
const busyComposers = vi.hoisted(() => new Map<string, Promise<unknown>>());

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_PACING_SPAWN_REFUSED: "agent_pacing_spawn_refused"
  },
  sendMessage: async () => refusals.at
}));
vi.mock("@/lib/agent/submit-prompt", () => ({
  async submitPastedPrompt({ id }: { id: string }) {
    await busyComposers.get(id);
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

  it("does not hold one session's request behind another's busy composer", async () => {
    const composerFreed = Promise.withResolvers<undefined>();
    busyComposers.set("busy", composerFreed.promise);
    const sessions = ["busy", "free"].map(id => ({
      id,
      conversationId: `conversation-${id}`
    }));
    function scanBoth(isWorking: boolean) {
      return carryOnAfterSpawnRefusals({
        sessions,
        isWorking: () => isWorking,
        isPaused: () => false
      });
    }

    await scanBoth(true);
    refusals.at = Date.now();
    const ended = scanBoth(false);
    await vi.waitFor(() => expect(submitted).toEqual(["free"]));

    composerFreed.resolve(undefined);
    await ended;
    expect(submitted).toEqual(["free", "busy"]);
  });
});
