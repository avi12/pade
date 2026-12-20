// Reading the speech bubble of Claude Code's `/buddy` pet off the terminal grid.
// Claude first draws what the pet says in a full frame, then redraws it without
// one, and by then transcript text may be painted over it. The speech is stored
// nowhere else, so the framed drawing is remembered, and a bubble that can no
// longer be read is handed back with the remembered lines to draw in its place.
//
// Coupled to what Claude draws: rounded frame, italic speech, hugging the pane's
// right edge. When that changes nothing matches, and nothing is drawn.

const FRAME_TOP_LEFT = "╭";
const FRAME_TOP_RIGHT = "╮";
const FRAME_BOTTOM_LEFT = "╰";
const FRAME_BOTTOM_RIGHT = "╯";
const FRAME_SIDE = "│";
const FRAME_TOP = "─";

/** How many blank columns Claude may leave between the frame and the pane's edge. */
const MAXIMUM_TRAILING_COLUMNS = 4;
/** The frame's side and the blank column inside it. */
const TEXT_INSET_COLUMNS = 2;
/** The rows the frame adds above and below the speech. */
const FRAME_ROWS = 2;
/** Less than this matches the remembered speech by chance, once its bar is gone. */
const MINIMUM_FRAGMENT_LENGTH = 3;
const WHITESPACE_RUN = /\s+/g;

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

/** A bubble to draw over the cells it covers. */
export interface PlacedBubble {
  readonly row: number;
  readonly column: number;
  readonly columns: number;
  readonly lines: readonly string[];
}

interface RememberedBubble {
  readonly lines: readonly string[];
  readonly speech: string;
  /** Counted from the pane's right edge, which the pet hugs through a resize. */
  readonly columnsFromEnd: number;
  readonly columns: number;
}

interface BubbleEdges {
  readonly startColumn: number;
  readonly endColumn: number;
}

interface SpeechRow extends BubbleEdges {
  readonly grid: BubbleGrid;
  readonly row: number;
}

function withoutWhitespace(text: string) {
  return text.replaceAll(WHITESPACE_RUN, "");
}

/** The speech on one row: its italic cells, everything else left blank. */
function speechOn({ grid, row, startColumn, endColumn }: SpeechRow) {
  let speech = "";
  for (let column = startColumn + TEXT_INSET_COLUMNS; column <= endColumn; column += 1) {
    const cell = grid.cellAt({
      row,
      column
    });
    speech += cell.isItalic ? cell.text : " ";
  }

  return speech.trimEnd();
}

/** The frame whose top edge is on `row`, when that edge is whole. */
function frameTopOn({ grid, row }: { grid: BubbleGrid; row: number }) {
  const lastColumn = grid.columns - 1;
  for (let endColumn = lastColumn; endColumn >= lastColumn - MAXIMUM_TRAILING_COLUMNS; endColumn -= 1) {
    const isCorner =
      grid.cellAt({
        row,
        column: endColumn
      }).text === FRAME_TOP_RIGHT;
    if (!isCorner) {
      continue;
    }

    let startColumn = endColumn - 1;
    while (
      startColumn > 0 &&
      grid.cellAt({
        row,
        column: startColumn
      }).text === FRAME_TOP
    ) {
      startColumn -= 1;
    }

    const isWhole =
      grid.cellAt({
        row,
        column: startColumn
      }).text === FRAME_TOP_LEFT;
    return isWhole
      ? {
          startColumn,
          endColumn
        }
      : null;
  }

  return null;
}

/** The lines of a frame opened on `topRow`, or null when any of them is damaged. */
function framedLines({ grid, topRow, edges }: { grid: BubbleGrid; topRow: number; edges: BubbleEdges }) {
  const lines: string[] = [];
  for (let row = topRow + 1; row < grid.rows; row += 1) {
    const start = grid.cellAt({
      row,
      column: edges.startColumn
    }).text;
    const end = grid.cellAt({
      row,
      column: edges.endColumn
    }).text;
    const isBottom = start === FRAME_BOTTOM_LEFT || end === FRAME_BOTTOM_RIGHT;
    if (isBottom) {
      return lines.length > 0 ? lines : null;
    }

    const isWholeLine = start === FRAME_SIDE && end === FRAME_SIDE;
    if (!isWholeLine) {
      return null;
    }

    const speech = speechOn({
      grid,
      row,
      ...edges
    });
    if (!speech) {
      return null;
    }

    lines.push(speech);
  }

  return null;
}

function findFramed(grid: BubbleGrid) {
  for (let topRow = grid.rows - 1; topRow >= 0; topRow -= 1) {
    const edges = frameTopOn({
      grid,
      row: topRow
    });
    if (!edges) {
      continue;
    }

    const lines = framedLines({
      grid,
      topRow,
      edges
    });
    if (lines) {
      return {
        lines,
        speech: withoutWhitespace(lines.join("")),
        columnsFromEnd: grid.columns - edges.startColumn,
        columns: edges.endColumn - edges.startColumn + 1
      };
    }
  }

  return null;
}

/** The remembered bubble where it stands now, when its speech can't be read there. */
function findUnreadable({ grid, remembered }: { grid: BubbleGrid; remembered: RememberedBubble }) {
  const startColumn = grid.columns - remembered.columnsFromEnd;
  if (startColumn < 0) {
    return null;
  }

  const edges = {
    startColumn,
    endColumn: startColumn + remembered.columns - 1
  };

  function hasBarOn(row: number) {
    return (
      grid.cellAt({
        row,
        column: startColumn
      }).text === FRAME_SIDE
    );
  }

  function readRow(row: number) {
    const speech = withoutWhitespace(
      speechOn({
        grid,
        row,
        ...edges
      })
    );
    const hasBar = hasBarOn(row);
    const isRemembered = speech.length > 0 && remembered.speech.includes(speech);
    return {
      speech,
      isAnchor: hasBar && isRemembered,
      isPart: (hasBar && speech.length > 0) || (isRemembered && speech.length >= MINIMUM_FRAGMENT_LENGTH)
    };
  }

  // Only a row that kept both its bar and its words proves the bubble is still up.
  // The bar is one cell, so it is checked before the row is read: this runs on
  // every screen the agent paints.
  let iAnchor = grid.rows - 1;
  while (iAnchor >= 0 && !(hasBarOn(iAnchor) && readRow(iAnchor).isAnchor)) {
    iAnchor -= 1;
  }

  if (iAnchor < 0) {
    return null;
  }

  let firstRow = iAnchor;
  while (firstRow > 0 && readRow(firstRow - 1).isPart) {
    firstRow -= 1;
  }

  let lastRow = iAnchor;
  while (lastRow < grid.rows - 1 && readRow(lastRow + 1).isPart) {
    lastRow += 1;
  }

  let visibleSpeech = "";
  for (let row = firstRow; row <= lastRow; row += 1) {
    visibleSpeech += readRow(row).speech;
  }

  if (visibleSpeech === remembered.speech) {
    return null;
  }

  const isFrameBelow =
    lastRow < grid.rows - 1 &&
    grid.cellAt({
      row: lastRow + 1,
      column: edges.endColumn
    }).text === FRAME_BOTTOM_RIGHT;
  const bottomRow = isFrameBelow ? lastRow + 1 : lastRow;
  return {
    row: Math.max(0, bottomRow + 1 - remembered.lines.length - FRAME_ROWS),
    column: startColumn,
    columns: remembered.columns,
    lines: remembered.lines
  };
}

/** Follows one terminal's bubble: feed it every new screen, and it answers with
 *  the bubble to draw, or null while there is none or it reads fine as it is. */
export function createBubbleReader() {
  let remembered: RememberedBubble | null = null;

  return (grid: BubbleGrid) => {
    const framed = findFramed(grid);
    if (framed) {
      remembered = framed;
      return null;
    }

    if (!remembered) {
      return null;
    }

    return findUnreadable({
      grid,
      remembered
    });
  };
}
