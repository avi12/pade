// Reading right-to-left runs out of xterm's buffer - the adapter that feeds the
// segmentation in `terminal-rtl`, kept beside it and away from the DOM so the
// overlay component is left with nothing to do but draw. The type-only xterm
// import pulls nothing of xterm into the bundle.

import type { IBufferCell, IBufferLine, IBufferRange, Terminal } from "@xterm/xterm";

import { ansiPaletteColor } from "@/lib/terminal/theme/terminal-theme";
import { containsRtl, rtlRow } from "@/lib/terminal/rtl/terminal-rtl";
import type { RtlCell, RtlRun } from "@/lib/terminal/rtl/terminal-rtl";

/** One run, placed on the row it was found on. `key` keeps Svelte's keyed
 *  `{#each}` stable while the viewport scrolls under it. */
export interface PlacedRtlRun extends RtlRun {
  readonly row: number;
  readonly key: string;
}

const DEFAULT_FOREGROUND = "var(--code-foreground)";
const DEFAULT_BACKGROUND = "var(--code-background)";
/** Truecolor arrives as one 24-bit number. */
const TRUECOLOR_HEX_LENGTH = 6;
const HEX_RADIX = 16;
/** xterm paints an invisible cell blank; the run still needs its width. */
const INVISIBLE_CELL_TEXT = " ";
/** `translateToString`'s flag for dropping the row's trailing whitespace. */
const SHOULD_TRIM_TRAILING_WHITESPACE = true;

function cellColor({
  isPalette,
  isTruecolor,
  value,
  fallback
}: {
  isPalette: boolean;
  isTruecolor: boolean;
  value: number;
  fallback: string;
}) {
  if (isPalette) {
    return ansiPaletteColor({ iColor: value });
  }

  if (isTruecolor) {
    return `#${value.toString(HEX_RADIX).padStart(TRUECOLOR_HEX_LENGTH, "0")}`;
  }

  return fallback;
}

/** One xterm cell as the overlay needs it, its colours resolved through the same
 *  design tokens as xterm's own palette - so the overlay follows a light/dark
 *  flip with the terminal under it and never has to be rebuilt for one. */
function rtlCell({ cell }: { cell: IBufferCell }) {
  const foreground = cellColor({
    isPalette: cell.isFgPalette(),
    isTruecolor: cell.isFgRGB(),
    value: cell.getFgColor(),
    fallback: DEFAULT_FOREGROUND
  });
  const background = cellColor({
    isPalette: cell.isBgPalette(),
    isTruecolor: cell.isBgRGB(),
    value: cell.getBgColor(),
    fallback: DEFAULT_BACKGROUND
  });
  const isInverse = cell.isInverse() !== 0;

  return {
    text: cell.isInvisible() !== 0 ? INVISIBLE_CELL_TEXT : cell.getChars(),
    foreground: isInverse ? background : foreground,
    background: isInverse ? foreground : background,
    bold: cell.isBold() !== 0,
    dim: cell.isDim() !== 0,
    italic: cell.isItalic() !== 0,
    underline: cell.isUnderline() !== 0,
    strikethrough: cell.isStrikethrough() !== 0
  };
}

/** One row's cells, read through the single scratch cell xterm hands back from
 *  every `getCell` - reading a row must not allocate an object per column. */
function rowCells({ line, scratch }: { line: IBufferLine; scratch: IBufferCell }) {
  const cells: RtlCell[] = [];
  for (let column = 0; column < line.length; column++) {
    cells.push(rtlCell({ cell: line.getCell(column, scratch) ?? scratch }));
  }

  return cells;
}

/** The columns of one row the selection covers. xterm reports only the two ends,
 *  in absolute buffer coordinates, so a row in the middle of a multi-row
 *  selection is selected end to end. */
export function rowSelection({
  selection,
  absoluteRow,
  columns
}: {
  selection: IBufferRange | undefined;
  absoluteRow: number;
  columns: number;
}) {
  if (!selection) {
    return undefined;
  }

  const isOutsideSelection = absoluteRow < selection.start.y || absoluteRow > selection.end.y;
  if (isOutsideSelection) {
    return undefined;
  }

  return {
    startColumn: absoluteRow === selection.start.y ? selection.start.x : 0,
    endColumn: absoluteRow === selection.end.y ? selection.end.x : columns
  };
}

/** Every right-to-left run on screen. Rows without one cost a string and a regex;
 *  the per-cell reads happen only on the rows that actually need drawing. */
export function rtlViewport({ terminal, isFocused }: { terminal: Terminal; isFocused: boolean }) {
  const buffer = terminal.buffer.active;
  const selection = terminal.getSelectionPosition();
  const scratch = buffer.getNullCell();
  const placed: PlacedRtlRun[] = [];

  for (let row = 0; row < terminal.rows; row++) {
    const absoluteRow = buffer.viewportY + row;
    const line = buffer.getLine(absoluteRow);
    const isLineWithoutRtl = !line || !containsRtl(line.translateToString(SHOULD_TRIM_TRAILING_WHITESPACE));
    if (isLineWithoutRtl) {
      continue;
    }

    const isCursorRow = isFocused && row === buffer.cursorY;
    const rowRuns = rtlRow({
      cells: rowCells({
        line,
        scratch
      }),
      cursorColumn: isCursorRow ? buffer.cursorX : undefined,
      selection: rowSelection({
        selection,
        absoluteRow,
        columns: line.length
      })
    });

    for (const run of rowRuns) {
      placed.push({
        ...run,
        row,
        key: `${row}:${run.startColumn}`
      });
    }
  }

  return placed;
}
