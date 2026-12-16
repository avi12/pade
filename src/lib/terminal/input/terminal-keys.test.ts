import { describe, expect, it, vi } from "vitest";

import { AgentId } from "@/lib/agent/agent-icon";
import { attachKeyOverrides } from "@/lib/terminal/input/terminal-keys";

function shiftEnterWrites(agent: string) {
  let handler: ((event: KeyboardEvent) => boolean) | undefined;
  const write = vi.fn(async () => undefined);
  const paste = vi.fn();
  attachKeyOverrides({
    terminal: {
      attachCustomKeyEventHandler(attached) {
        handler = attached;
      },
      paste,
      hasSelection: () => false,
      getSelection: () => ""
    },
    agentId: () => agent,
    write,
    openFind: vi.fn()
  });
  // The tests run in Node, which has no KeyboardEvent: the handler reads these fields only
  handler?.(
    {
      type: "keydown",
      key: "Enter",
      shiftKey: true,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn()
    } as unknown as KeyboardEvent
  );

  return {
    written: write.mock.calls.flat(),
    pasted: paste.mock.calls.flat()
  };
}

describe("Shift+Enter", () => {
  it("sends Antigravity Alt+Enter, the newline it always receives", () => {
    expect(shiftEnterWrites(AgentId.ANTIGRAVITY)).toStrictEqual({
      written: ["\x1b\r"],
      pasted: []
    });
  });

  it("sends Claude a raw line feed", () => {
    expect(shiftEnterWrites(AgentId.CLAUDE)).toStrictEqual({
      written: ["\n"],
      pasted: []
    });
  });

  it("pastes the newline for the other agents", () => {
    expect(shiftEnterWrites(AgentId.CODEX)).toStrictEqual({
      written: [],
      pasted: ["\n"]
    });
  });
});
