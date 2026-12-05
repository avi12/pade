import { describe, expect, it } from "vitest";

import { AgentId } from "@/lib/agent/agent-icon";
import { interruptKeysOf } from "@/lib/agent/interrupt-keys";
import { ESCAPE } from "@/lib/terminal/input/terminal-sequences";

const CONTROL_G = String.fromCharCode(0x07);

function chat(bindings: Record<string, string | null>) {
  return {
    bindings: [
      {
        context: "Chat",
        bindings
      }
    ]
  };
}

function interruptOf({
  command,
  keybindings = null
}: {
  command: string;
  keybindings?: ReturnType<typeof chat> | null;
}) {
  return interruptKeysOf({
    command,
    keybindings
  }).interrupt;
}

describe("interruptKeysOf", () => {
  it("presses Claude's Esc once by default and holds through its hook", () => {
    expect(
      interruptKeysOf({
        command: AgentId.CLAUDE,
        keybindings: null
      })
    ).toEqual({
      interrupt: {
        keystrokes: [ESCAPE],
        presses: 1
      },
      canHoldToolCalls: true
    });
  });

  it("keeps the default when the user only adds a chord for the action", () => {
    const interrupt = interruptOf({
      command: AgentId.CLAUDE,
      keybindings: chat({ "ctrl+g": "chat:cancel" })
    });
    expect(interrupt?.keystrokes).toEqual([ESCAPE]);
  });

  it("follows the user's chord once the default is unbound, and none once all are", () => {
    const moved = interruptOf({
      command: AgentId.CLAUDE,
      keybindings: chat({
        escape: null,
        "ctrl+g": "chat:cancel"
      })
    });
    expect(moved?.keystrokes).toEqual([CONTROL_G]);
    expect(
      interruptOf({
        command: AgentId.CLAUDE,
        keybindings: chat({ escape: null })
      })
    ).toBeNull();
  });

  it("knows OpenCode's double Esc and takes Esc for any other terminal agent", () => {
    expect(interruptOf({ command: AgentId.OPENCODE })?.presses).toBe(2);
    for (const command of [AgentId.CODEX, AgentId.COPILOT, AgentId.AIDER]) {
      expect(
        interruptKeysOf({
          command,
          keybindings: null
        })
      ).toEqual({
        interrupt: {
          keystrokes: [ESCAPE],
          presses: 1
        },
        canHoldToolCalls: false
      });
    }
  });
});
