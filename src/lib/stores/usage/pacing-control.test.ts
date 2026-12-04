import { describe, expect, it, vi } from "vitest";

import { Command } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { setRestPart } from "@/lib/stores/usage/pacingControl.svelte";

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn(async () => undefined) }));

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: mocks.sendMessage
}));

describe("setRestPart", () => {
  it("sends the rest's end in whole milliseconds, which is all the hook's file takes", async () => {
    await setRestPart({
      target: {
        command: "claude",
        conversationId: "conversation"
      },
      restUntil: 1796407374566.449
    });

    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.AGENT_SET_PACING_CONTROL, {
      command: "claude",
      conversationId: "conversation",
      part: {
        part: "rest",
        value: 1796407374567
      }
    });
  });
});
