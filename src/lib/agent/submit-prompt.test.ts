import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const sent: string[] = [];
  const composingChecks: boolean[] = [];
  return {
    sent,
    composingChecks
  };
});

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    PTY_WRITE: "pty_write"
  },
  async sendMessage(_command: string, { data }: { data: string }) {
    state.sent.push(data);
  }
}));
vi.mock("@/lib/stores/session/composerDrafts.svelte", () => ({
  isComposing: () => state.composingChecks.shift() ?? false,
  async whenComposerFree() {}
}));
vi.mock("@/lib/stores/session/sessions.svelte", () => ({
  sessionStatus: () => "working"
}));
vi.mock("@/lib/terminal/input/terminal-input", () => ({
  pastedText: (text: string) => `paste:${text}`,
  PROMPT_SUBMIT: "enter"
}));

const { submitPastedPrompt, submitTypedCommand } = await import("@/lib/agent/submit-prompt");

async function instant() {}

describe("submitPastedPrompt", () => {
  beforeEach(() => {
    state.sent.length = 0;
    state.composingChecks.length = 0;
  });

  it("never interleaves two callers' pastes and Enters on one session", async () => {
    await Promise.all([
      submitPastedPrompt({
        id: "a",
        text: "one",
        wait: instant
      }),
      submitTypedCommand({
        id: "a",
        command: "/goal clear",
        wait: instant
      }),
      submitPastedPrompt({
        id: "a",
        text: "two",
        wait: instant
      })
    ]);
    expect(state.sent).toEqual(["paste:one", "enter", "/goal clear", "enter", "paste:two", "enter"]);
  });

  it("checks the composer again right before writing and waits when the user took it", async () => {
    state.composingChecks.push(true);
    await submitPastedPrompt({
      id: "a",
      text: "late",
      wait: instant
    });
    expect(state.composingChecks).toEqual([]);
    expect(state.sent).toEqual(["paste:late", "enter"]);
  });

  it("types nothing once the request went stale", async () => {
    await expect(
      submitPastedPrompt({
        id: "a",
        text: "old",
        wait: instant,
        isStale: () => true
      })
    ).rejects.toThrow();
    expect(state.sent).toEqual([]);
  });
});
