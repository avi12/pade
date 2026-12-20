import { describe, expect, it } from "vitest";

import { createBubbleReader } from "@/lib/terminal/buddy/buddy-bubble";
import type { BubbleCell, BubbleGrid } from "@/lib/terminal/buddy/buddy-bubble";

// Underscores mark where the italic speech starts and ends; they take no cell.
const ITALIC_MARK = "_";

function gridOf(rows: readonly string[]) {
  const cells = rows.map(row => {
    let isItalic = false;
    const line: BubbleCell[] = [];
    for (const text of row) {
      if (text === ITALIC_MARK) {
        isItalic = !isItalic;
        continue;
      }

      line.push({
        text,
        isItalic
      });
    }
    return line;
  });
  return {
    rows: rows.length,
    columns: Math.max(...cells.map(line => line.length)),
    cellAt: ({ row, column }) =>
      cells[row]?.[column] ?? {
        text: " ",
        isItalic: false
      }
  } satisfies BubbleGrid;
}

const LINES = ["Files aren't up", "yet. I'm watching", "the build."];
const FRAMED = [
  "transcript            ╭───────────────────╮ ",
  "transcript            │ _Files aren't up_   │ ",
  "transcript            │ _yet. I'm watching_ │ ",
  "transcript            │ _the build._        │ ",
  "transcript            ╰───────────────────╯ ",
  "                                  /)_(\\     "
];
const UNFRAMED = [
  "transcript                                  ",
  "transcript                                  ",
  "transcript            │ _Files aren't_        ",
  "transcript            │ _up yet. I'm_",
  "transcript            │ _watching the build._",
  "                                  /)_(\\     "
];
const PAINTED_OVER = UNFRAMED.with(3, "a long line painted over the bubb_I'm_");
const BROKEN_EDGE = "a long line over the corner ──────────────╯ ";
const GONE = UNFRAMED.map(() => "transcript                                  ");

describe("createBubbleReader", () => {
  it("leaves a framed bubble to the terminal", () => {
    const read = createBubbleReader();
    expect(read(gridOf(FRAMED))).toBeNull();
  });

  it("redraws a bubble whose frame is painted over, words intact", () => {
    const whole = {
      row: 0,
      column: 22,
      columns: 21,
      lines: LINES
    };
    expect(createBubbleReader()(gridOf(FRAMED.with(4, BROKEN_EDGE)))).toEqual(whole);
    expect(createBubbleReader()(gridOf(FRAMED.with(0, BROKEN_EDGE.replace("╯", "╮"))))).toEqual(whole);
  });

  it("gives a bubble its frame back once Claude drops it", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    expect(read(gridOf(UNFRAMED))?.lines).toEqual(LINES);
  });

  it("follows the speech when Claude wraps it wider and its bar moves, as after a resize", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    const rewrapped = [
      ...UNFRAMED.slice(0, 2),
      "a long line painted over the bubb_n't up yet._",
      "transcript          │ _I'm watching the_      ",
      "a transcript line in _italics here the build._",
      "                                  /)_(\\     "
    ];
    expect(read(gridOf(rewrapped))).toEqual({
      row: 0,
      column: 20,
      columns: 23,
      lines: LINES
    });
  });

  it("redraws the remembered speech over a bubble painted over by the transcript", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    expect(read(gridOf(PAINTED_OVER))).toEqual({
      row: 0,
      column: 22,
      columns: 21,
      lines: LINES
    });
  });

  it("covers the old frame's bottom edge when a framed line is painted over", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    const damaged = FRAMED.with(2, "a long line painted over the bubb_watching_ │ ");
    expect(read(gridOf(damaged))?.row).toBe(0);
  });

  it("draws nothing once the bubble is gone, even when the same words show up there", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    expect(read(gridOf(GONE))).toBeNull();
    expect(read(gridOf(GONE.with(3, "transcript              _the build._")))).toBeNull();
  });

  it("draws nothing for a damaged bubble it never saw whole", () => {
    const read = createBubbleReader();
    expect(read(gridOf(PAINTED_OVER))).toBeNull();
  });

  it("never puts old speech over a different bubble", () => {
    const read = createBubbleReader();
    read(gridOf(FRAMED));
    expect(read(gridOf(GONE.with(3, "transcript            │ _Nice commit!_        ")))).toBeNull();
  });
});
