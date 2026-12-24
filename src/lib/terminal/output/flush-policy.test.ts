import { describe, expect, it } from "vitest";

import { terminalFlushMode, TerminalFlushMode } from "@/lib/terminal/output/flush-policy";

describe("terminalFlushMode", () => {
  it("tracks frames for the terminal in front", () => {
    expect(
      terminalFlushMode({
        isShown: true,
        isWindowFocused: true,
        isReadingScrollback: false,
        isScrolling: false
      })
    ).toBe(TerminalFlushMode.ANIMATION_FRAME);
  });

  it("bounds output paints in an unfocused window", () => {
    expect(
      terminalFlushMode({
        isShown: true,
        isWindowFocused: false,
        isReadingScrollback: false,
        isScrolling: false
      })
    ).toBe(TerminalFlushMode.BACKGROUND);
  });

  it("bounds output paints for a hidden tab", () => {
    expect(
      terminalFlushMode({
        isShown: false,
        isWindowFocused: true,
        isReadingScrollback: false,
        isScrolling: false
      })
    ).toBe(TerminalFlushMode.BACKGROUND);
  });

  it("bounds output paints while the user reads scrollback", () => {
    expect(
      terminalFlushMode({
        isShown: true,
        isWindowFocused: true,
        isReadingScrollback: true,
        isScrolling: false
      })
    ).toBe(TerminalFlushMode.BACKGROUND);
  });

  it("defers output paints during an active wheel gesture", () => {
    expect(
      terminalFlushMode({
        isShown: true,
        isWindowFocused: true,
        isReadingScrollback: true,
        isScrolling: true
      })
    ).toBe(TerminalFlushMode.DEFERRED);
  });
});
