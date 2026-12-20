// Reading the speech bubble of Claude Code's `/buddy` pet off the terminal grid.
// Claude first draws what the pet says in a full frame, then redraws it without
// one, and transcript text may be painted over either. The speech is stored nowhere
// else, so it is remembered while every line can be read, and a bubble whose words
// or frame are no longer whole is handed back to be drawn again in its place.
//
// Coupled to what Claude draws: rounded frame, italic speech, hugging the pane's
// right edge. When that changes nothing matches, and nothing is drawn.

const FRAME_TOP_LEFT = "╭";
const FRAME_TOP_RIGHT = "╮";
const FRAME_BOTTOM_LEFT = "╰";
const FRAME_BOTTOM_RIGHT = "╯";
const FRAME_SIDE = "│";
const FRAME_EDGE = "─";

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

interface FrameEdge extends SpeechRow {
  readonly startCorner: string;
  readonly endCorner: string;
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

/** Whether a frame's top or bottom edge is unbroken from corner to corner. */
function isEdgeWhole({ grid, row, startColumn, endColumn, startCorner, endCorner }: FrameEdge) {
  for (let column = startColumn; column <= endColumn; column += 1) {
    const { text } = grid.cellAt({
      row,
      column
    });
    const isCornerInPlace =
      (column === startColumn && text === startCorner) || (column === endColumn && text === endCorner);
    const isPartOfEdge = isCornerInPlace || text === FRAME_EDGE;
    if (!isPartOfEdge) {
      return false;
    }
  }

  return true;
}

/** Whether the row still shows one corner of that edge - enough to know the frame
 *  ends here, however much of the rest is painted over. */
function hasCorner({ grid, row, startColumn, endColumn, startCorner, endCorner }: FrameEdge) {
  return (
    grid.cellAt({
      row,
      column: startColumn
    }).text === startCorner ||
    grid.cellAt({
      row,
      column: endColumn
    }).text === endCorner
  );
}

/** The frame whose last line of speech is on `bottomRow`, closed at `endColumn` -
 *  null unless every one of its lines can be read. */
function framedAt({ grid, bottomRow, endColumn }: { grid: BubbleGrid; bottomRow: number; endColumn: number }) {
  let startColumn = endColumn - 1;
  while (
    startColumn >= 0 &&
    grid.cellAt({
      row: bottomRow,
      column: startColumn
    }).text !== FRAME_SIDE
  ) {
    startColumn -= 1;
  }

  if (startColumn < 0) {
    return null;
  }

  const lines: string[] = [];
  let row = bottomRow;
  while (
    row >= 0 &&
    grid.cellAt({
      row,
      column: startColumn
    }).text === FRAME_SIDE &&
    grid.cellAt({
      row,
      column: endColumn
    }).text === FRAME_SIDE
  ) {
    const speech = speechOn({
      grid,
      row,
      startColumn,
      endColumn
    });
    if (!speech) {
      return null;
    }

    lines.unshift(speech);
    row -= 1;
  }

  const top = {
    grid,
    row,
    startColumn,
    endColumn,
    startCorner: FRAME_TOP_LEFT,
    endCorner: FRAME_TOP_RIGHT
  };
  const bottom = {
    grid,
    row: bottomRow + 1,
    startColumn,
    endColumn,
    startCorner: FRAME_BOTTOM_LEFT,
    endCorner: FRAME_BOTTOM_RIGHT
  };
  const hasEveryLine = hasCorner(top) && hasCorner(bottom);
  if (!hasEveryLine) {
    return null;
  }

  const columns = endColumn - startColumn + 1;
  const placed: PlacedBubble = {
    row,
    column: startColumn,
    columns,
    lines
  };
  const remembered: RememberedBubble = {
    lines,
    speech: withoutWhitespace(lines.join("")),
    columnsFromEnd: grid.columns - startColumn,
    columns
  };
  return {
    placed,
    remembered,
    isWhole: isEdgeWhole(top) && isEdgeWhole(bottom)
  };
}

function findFramed(grid: BubbleGrid) {
  const lastColumn = grid.columns - 1;
  for (let row = grid.rows - 2; row > 0; row -= 1) {
    for (let endColumn = lastColumn; endColumn >= lastColumn - MAXIMUM_TRAILING_COLUMNS; endColumn -= 1) {
      const isFrameSide =
        grid.cellAt({
          row,
          column: endColumn
        }).text === FRAME_SIDE;
      const framed =
        isFrameSide &&
        framedAt({
          grid,
          bottomRow: row,
          endColumn
        });
      if (framed) {
        return framed;
      }
    }
  }

  return null;
}

/** The remembered bubble where it stands now, its frame gone or its words painted over. */
function findDamaged({ grid, remembered }: { grid: BubbleGrid; remembered: RememberedBubble }) {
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
 *  the bubble to draw, or null while there is none or Claude's own is whole. */
export function createBubbleReader() {
  let remembered: RememberedBubble | null = null;

  return (grid: BubbleGrid) => {
    const framed = findFramed(grid);
    if (framed) {
      remembered = framed.remembered;
      return framed.isWhole ? null : framed.placed;
    }

    if (!remembered) {
      return null;
    }

    return findDamaged({
      grid,
      remembered
    });
  };
}
