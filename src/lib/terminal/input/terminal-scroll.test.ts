import { describe, expect, it } from "vitest";

import { wheelScrollsTerminalDocument } from "@/lib/terminal/input/terminal-scroll";

describe("wheelScrollsTerminalDocument", () => {
  it("defers only for a wheel tick moving xterm's own viewport", () => {
    expect(
      wheelScrollsTerminalDocument({
        isAgentOwningMouse: false,
        hasNativeScrollback: true
      })
    ).toBe(true);
  });

  it("never defers while a fullscreen agent owns the mouse - the repaint IS the scroll", () => {
    expect(
      wheelScrollsTerminalDocument({
        isAgentOwningMouse: true,
        hasNativeScrollback: false
      })
    ).toBe(false);
    // Claude on the alternate screen: grabbed the mouse, and xterm may still hold
    // scrollback from before the switch. The tick is still input, not a scroll.
    expect(
      wheelScrollsTerminalDocument({
        isAgentOwningMouse: true,
        hasNativeScrollback: true
      })
    ).toBe(false);
  });

  it("never defers when the tick is forwarded as PageUp/PageDown", () => {
    expect(
      wheelScrollsTerminalDocument({
        isAgentOwningMouse: false,
        hasNativeScrollback: false
      })
    ).toBe(false);
  });
});
