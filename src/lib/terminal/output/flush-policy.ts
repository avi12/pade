// When buffered terminal output is flushed to xterm: every frame, at a bounded
// background cadence, or deferred while the user scrolls.

export const TerminalFlushMode = {
  ANIMATION_FRAME: "animation-frame",
  BACKGROUND: "background",
  DEFERRED: "deferred"
} as const;

/** Foreground output tracks the display unless the user is reading scrollback;
 * background and scrolled-back output stays live at a bounded cadence so token
 * streams cannot continuously compete with another app or the user's scrolling. */
export function terminalFlushMode({
  isShown,
  isWindowFocused,
  isReadingScrollback,
  isScrolling
}: {
  isShown: boolean;
  isWindowFocused: boolean;
  isReadingScrollback: boolean;
  isScrolling: boolean;
}) {
  if (isScrolling) {
    return TerminalFlushMode.DEFERRED;
  }

  return isShown && isWindowFocused && !isReadingScrollback
    ? TerminalFlushMode.ANIMATION_FRAME
    : TerminalFlushMode.BACKGROUND;
}
