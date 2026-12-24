// The capture-phase keydown plumbing every app-wide shortcut family shares
// (tab-shortcuts, pane-shortcuts): the text-field bail-out, the event
// consumption that beats xterm and the browser to a chord, and the listener's
// add/remove. A family supplies only how it reads a chord and what it runs.

import { isEditingText } from "@/lib/ui/keyboard/focus";

/** Listen for app-wide chords in the capture phase; returns the matching
 *  unregister. `match` reads a keydown into its shortcut (null when it is none
 *  of this family's), `run` performs a matched one. */
export function registerCaptureShortcuts<T>({
  match,
  run
}: {
  match: (event: KeyboardEvent) => T | null;
  run: (shortcut: T) => void;
}) {
  function onKeyDown(event: KeyboardEvent) {
    const shortcut = match(event);
    if (shortcut === null) {
      return;
    }

    // Leave app text fields (session rename, commit message) to their own key
    // handling. The terminal's textarea is deliberately not exempt - these
    // shortcuts must work while an agent has focus, which is the common case.
    if (isEditingText(document.activeElement)) {
      return;
    }

    // Win over the terminal and any browser default (Ctrl+W closing the
    // webview, Alt+Arrow history nav) by consuming the event here in the
    // capture phase, so xterm never sees the raw chord.
    event.preventDefault();
    event.stopImmediatePropagation();
    run(shortcut);
  }

  addEventListener("keydown", onKeyDown, { capture: true });
  return () => removeEventListener("keydown", onKeyDown, { capture: true });
}
