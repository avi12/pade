import { describe, expect, it } from "vitest";

import { findRoom, wrappedRows } from "@/lib/terminal/buddy/buddy-room";

const COLUMNS = 80;
const ROWS = 30;

/** A grid whose rows show the given text from the left, blank past it. */
function gridOf(lengths: readonly number[]) {
  return {
    rows: ROWS,
    columns: COLUMNS,
    isBlank: ({ row, column }: { row: number; column: number }) => column >= (lengths[row] ?? 0)
  };
}

const LINE = "*taps the log file* Careful? Ha. The last carefree thing I trusted was a symlink.";

describe("wrappedRows", () => {
  it("wraps whole words", () => {
    expect(
      wrappedRows({
        text: "one two three",
        width: 7
      })
    ).toBe(2);
  });

  it("breaks a word longer than the row", () => {
    expect(
      wrappedRows({
        text: "abcdefghij",
        width: 4
      })
    ).toBe(3);
  });
});

describe("findRoom", () => {
  it("stands right above the pet when the chat leaves room", () => {
    const box = findRoom({
      grid: gridOf(Array.from({ length: ROWS }, () => 20)),
      line: LINE
    });
    expect(box).not.toBeNull();
    expect((box?.row ?? 0) + (box?.rows ?? 0)).toBe(ROWS - 5);
    expect((box?.column ?? 0) + (box?.columns ?? 0)).toBe(COLUMNS - 2);
  });

  it("moves up past chat text that reaches the right edge", () => {
    const lengths = Array.from({ length: ROWS }, (_, row) => (row >= ROWS - 12 ? COLUMNS : 10));
    const box = findRoom({
      grid: gridOf(lengths),
      line: LINE
    });
    expect((box?.row ?? 0) + (box?.rows ?? 0)).toBeLessThanOrEqual(ROWS - 12);
  });

  it("keeps a blank cell between its frame and the chat", () => {
    // A 31-column bubble would end flush against this text's last column.
    const textColumns = COLUMNS - 2 - 31;
    const box = findRoom({
      grid: gridOf(Array.from({ length: ROWS }, () => textColumns)),
      line: LINE
    });
    expect(box).not.toBeNull();
    expect(box?.column ?? 0).toBeGreaterThan(textColumns);
  });

  it("stands over the pet's sleeping z's as if they were blank", () => {
    const base = gridOf(Array.from({ length: ROWS }, () => 20));
    const grid = {
      ...base,
      isBlank: ({ row, column }: { row: number; column: number }) =>
        !(row === ROWS - 6 && column === COLUMNS - 4) &&
        base.isBlank({
          row,
          column
        })
    };
    const box = findRoom({
      grid,
      line: LINE
    });
    expect((box?.row ?? 0) + (box?.rows ?? 0)).toBe(ROWS - 5);
    expect((box?.column ?? 0) + (box?.columns ?? 0)).toBe(COLUMNS - 2);
  });

  it("finds nothing when every row is full", () => {
    expect(
      findRoom({
        grid: gridOf(Array.from({ length: ROWS }, () => COLUMNS)),
        line: LINE
      })
    ).toBeNull();
  });
});
