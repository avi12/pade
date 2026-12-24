// Where Claude drew its `/buddy` pet's bubble on the terminal grid, so PADE's
// bubble covers it exactly. The words are known (from PADE's plugin, never off
// the screen); the grid only says where they are: rows whose italic text is a
// piece of that speech, next to the pane's right edge. The transcript may have
// painted over some rows, so one readable piece is enough.

const FRAME_SIDE = "│";
const FRAME_TOP = new Set(["╭", "─", "╮"]);
const FRAME_BOTTOM = new Set(["╰", "─", "╯"]);
/** The shortest piece of a row that proves it is the speech, not a lone word. */
const MINIMUM_PIECE_LENGTH = 4;
/** The bar and the blank between it and the words. */
const TEXT_INSET_COLUMNS = 2;
const WHITESPACE_RUN = /\s+/g;
/** How far up from the bottom the bubble can float: the pet's region and the
 *  prompt stacked under it. Italic transcript text further up is never it. */
const SEARCHED_ROWS = 24;

export interface BubbleCell {
  readonly text: string;
  readonly isItalic: boolean;
}

/** The rows on screen, read cell by cell. */
export interface BubbleGrid {
  readonly rows: number;
  readonly columns: number;
  readonly cellAt: (position: { row: number; column: number }) => BubbleCell;
}

/** The cells a bubble takes, frame included. */
export interface BubbleBox {
  readonly row: number;
  readonly column: number;
  readonly rows: number;
  readonly columns: number;
}

interface SpeechRun {
  readonly startColumn: number;
  readonly endColumn: number;
}

function withoutWhitespace(text: string) {
  return text.replaceAll(WHITESPACE_RUN, "");
}

/** The italic run on a row from the right half on, if it is part of `speech`. */
function speechRunOn({ grid, row, speech }: { grid: BubbleGrid; row: number; speech: string }) {
  let startColumn = -1;
  let endColumn = -1;
  let text = "";
  for (let column = Math.floor(grid.columns / 2); column < grid.columns; column += 1) {
    const cell = grid.cellAt({
      row,
      column
    });
    if (!cell.isItalic) {
      continue;
    }

    if (startColumn < 0) {
      startColumn = column;
    }

    endColumn = column;
    text += cell.text;
  }

  const piece = withoutWhitespace(text);
  const isSpeech = piece.length >= MINIMUM_PIECE_LENGTH && speech.includes(piece);
  if (!isSpeech) {
    return null;
  }

  const run: SpeechRun = {
    startColumn,
    endColumn
  };
  return run;
}

function isEdgeRow({
  grid,
  row,
  run,
  glyphs
}: {
  grid: BubbleGrid;
  row: number;
  run: SpeechRun;
  glyphs: ReadonlySet<string>;
}) {
  const isOnGrid = row >= 0 && row < grid.rows;
  return (
    isOnGrid &&
    glyphs.has(
      grid.cellAt({
        row,
        column: run.startColumn
      }).text
    )
  );
}

/** The box of the bubble saying `line`, or null while none of it can be read. */
export function locateBubble({ grid, line }: { grid: BubbleGrid; line: string }) {
  const speech = withoutWhitespace(line);
  const lowestSearchedRow = Math.max(0, grid.rows - SEARCHED_ROWS);
  let bottomRow = grid.rows - 1;
  let bottomRun: SpeechRun | null = null;
  for (; bottomRow >= lowestSearchedRow; bottomRow -= 1) {
    bottomRun = speechRunOn({
      grid,
      row: bottomRow,
      speech
    });

    if (bottomRun !== null) {
      break;
    }
  }

  if (bottomRun === null) {
    return null;
  }

  let topRow = bottomRow;
  let startColumn = bottomRun.startColumn;
  let endColumn = bottomRun.endColumn;
  while (topRow > 0) {
    const run = speechRunOn({
      grid,
      row: topRow - 1,
      speech
    });
    if (run === null) {
      break;
    }

    topRow -= 1;
    startColumn = Math.min(startColumn, run.startColumn);
    endColumn = Math.max(endColumn, run.endColumn);
  }

  const frameColumn = Math.max(0, startColumn - TEXT_INSET_COLUMNS);
  const frameRun: SpeechRun = {
    startColumn: frameColumn,
    endColumn
  };
  const hasBar =
    grid.cellAt({
      row: bottomRow,
      column: frameColumn
    }).text === FRAME_SIDE;
  const hasTop = isEdgeRow({
    grid,
    row: topRow - 1,
    run: frameRun,
    glyphs: FRAME_TOP
  });
  const hasBottom = isEdgeRow({
    grid,
    row: bottomRow + 1,
    run: frameRun,
    glyphs: FRAME_BOTTOM
  });
  const firstRow = hasTop ? topRow - 1 : topRow;
  const lastRow = hasBottom ? bottomRow + 1 : bottomRow;
  const firstColumn = hasBar || hasTop ? frameColumn : startColumn;
  const box: BubbleBox = {
    row: firstRow,
    column: firstColumn,
    rows: lastRow - firstRow + 1,
    columns: Math.min(grid.columns - 1, endColumn + TEXT_INSET_COLUMNS) - firstColumn + 1
  };
  return box;
}
