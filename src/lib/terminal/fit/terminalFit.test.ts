import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTerminalFit } from "@/lib/terminal/fit/terminalFit.svelte";

const NUDGE_SETTLED_MS = 1_000;

function spiedGrid() {
  const grid = new Terminal({
    cols: 80,
    rows: 24
  });
  const resize = vi.spyOn(grid, "resize");
  return {
    grid,
    resize
  };
}

describe("createTerminalFit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never resizes a disposed grid when the repaint nudge comes back", () => {
    const { grid, resize } = spiedGrid();
    const fit = createTerminalFit({
      terminal: () => grid,
      viewport: () => undefined,
      resizeAgent: async () => {},
      noteResize: () => {}
    });

    fit.repaintAgent();
    expect(resize).toHaveBeenCalledTimes(1);

    fit.dispose();
    vi.advanceTimersByTime(NUDGE_SETTLED_MS);
    expect(resize).toHaveBeenCalledTimes(1);
    grid.dispose();
  });
});
