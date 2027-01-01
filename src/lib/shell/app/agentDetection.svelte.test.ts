import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import { sendMessage } from "@/lib/ipc/messaging";
import { createAgentDetection } from "@/lib/shell/app/agentDetection.svelte";
import type { Agent } from "@/lib/types/agent";

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENTS_DETECT: "agents_detect",
    AGENTS_REDETECT: "agents_redetect"
  },
  EventType: {
    AGENTS_DETECTED: "agents://detected"
  },
  sendMessage: vi.fn(),
  onMessage: vi.fn(() => fakeSubscription())
}));

const BOOT_BUDGET_MS = 6_000;

function agent(id: string) {
  const detected: Agent = {
    id,
    label: id,
    command: id,
    reordersBidi: false
  };
  return detected;
}

function heldAnswers() {
  const answers: ((agents: Agent[]) => void)[] = [];
  vi.mocked(sendMessage).mockImplementation(
    async () =>
      await new Promise<Agent[]>(resolve => {
        answers.push(resolve);
      })
  );
  return answers;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createAgentDetection", () => {
  it("still adopts the boot detection that answers after the budget ran out", async () => {
    vi.useFakeTimers();
    const answers = heldAnswers();
    const detection = createAgentDetection();
    const booting = detection.detectWithinBootBudget();
    await vi.advanceTimersByTimeAsync(BOOT_BUDGET_MS);
    await booting;
    expect(detection.agents).toEqual([]);

    answers[0]([agent("claude")]);
    await vi.waitFor(() => expect(detection.agents).toEqual([agent("claude")]));
  });

  it("drops an older redetect that answers after a newer one", async () => {
    const answers = heldAnswers();
    const detection = createAgentDetection();
    const older = detection.redetectAgents();
    const newer = detection.redetectAgents();
    answers[1]([agent("codex")]);
    await newer;
    answers[0]([agent("claude")]);
    await older;
    expect(detection.agents).toEqual([agent("codex")]);
  });
});
