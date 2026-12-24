import { describe, expect, it } from "vitest";

import { locateBubble } from "@/lib/terminal/buddy/buddy-placement";
import type { BubbleCell, BubbleGrid } from "@/lib/terminal/buddy/buddy-placement";

// Underscores mark where italic text starts and ends; they take no cell.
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

const LINE = "Files aren't up yet. I'm watching the build.";
const FRAMED = [
  "transcript            ╭───────────────────╮ ",
  "transcript            │ _Files aren't up_   │ ",
  "transcript            │ _yet. I'm watching_ │ ",
  "transcript            │ _the build._        │ ",
  "transcript            ╰───────────────────╯ ",
  "                                  (o.o)     "
];
const UNFRAMED = [
  "transcript                                  ",
  "transcript                                  ",
  "transcript            │ _Files aren't_        ",
  "transcript            │ _up yet. I'm_",
  "transcript            │ _watching the build._",
  "                                  (o.o)     "
];

describe("locateBubble", () => {
  it("covers a framed bubble, frame included", () => {
    expect(
      locateBubble({
        grid: gridOf(FRAMED),
        line: LINE
      })
    ).toEqual({
      row: 0,
      column: 22,
      rows: 5,
      columns: 21
    });
  });

  it("covers a bubble Claude drew with only its bar", () => {
    expect(
      locateBubble({
        grid: gridOf(UNFRAMED),
        line: LINE
      })
    ).toEqual({
      row: 2,
      column: 22,
      rows: 3,
      columns: 22
    });
  });

  it("finds a bubble whose first row the transcript painted over", () => {
    const painted = UNFRAMED.with(2, "a long line painted over the bubble here..");
    expect(
      locateBubble({
        grid: gridOf(painted),
        line: LINE
      })?.row
    ).toBe(3);
  });

  it("finds nothing while none of the words can be read", () => {
    const gone = UNFRAMED.map(() => "transcript                                  ");
    expect(
      locateBubble({
        grid: gridOf(gone),
        line: LINE
      })
    ).toBeNull();
  });

  it("never takes italic transcript text for other words", () => {
    expect(
      locateBubble({
        grid: gridOf(UNFRAMED),
        line: "Something else entirely"
      })
    ).toBeNull();
  });
});
