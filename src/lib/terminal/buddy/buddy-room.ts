// Where the `/buddy` pet's bubble can stand without covering anything: the
// blank cells nearest the pet, at the bottom-right of the pane. The grid is
// read cell by cell, counted once into a sum table, so each place tried costs
// the same however big the bubble.

/** Columns of Claude's widest bubble, frame included. */
const WIDEST_BUBBLE_COLUMNS = 39;
/** Columns the bubble may take, widest first: a narrower one fits more gaps. */
const BUBBLE_WIDTHS = [WIDEST_BUBBLE_COLUMNS, 31, 23];
/** The text keeps this many columns clear on each side, the frame included. */
const INLINE_INSET_COLUMNS = 2;
/** And this many rows above and below it. */
const BLOCK_INSET_ROWS = 1;
/** Blank cells kept between the frame and any text around it. */
const CLEAR_CELLS = 1;
/** The pet's own cell beside the prompt: never covered. */
const PET_COLUMNS = 13;
const PET_ROWS = 5;
/** Rows above the pet where it draws a passing prop (its sleeping "z z Z"):
 *  part of the pet, not chat, so the bubble may stand over them. */
const PET_PROP_ROWS = 3;
/** Blank columns kept between any bubble and the pane's right edge. */
const TRAILING_COLUMNS = 2;
/** How far up from the bottom a bubble may stand, so it stays by the pet. */
const SEARCHED_ROWS = 24;
/** A row is about twice as tall as a column is wide. */
const ROW_WEIGHT = 2;
const WHITESPACE = /\s+/;

/** The visible rows, read as whether each cell shows nothing. */
export interface RoomGrid {
  readonly rows: number;
  readonly columns: number;
  readonly isBlank: (position: { row: number; column: number }) => boolean;
}

/** The cells a bubble takes, frame included. */
export interface RoomBox {
  readonly row: number;
  readonly column: number;
  readonly rows: number;
  readonly columns: number;
}

/** How many rows `text` takes wrapped to `width` columns: words kept whole
 *  when they fit, broken where a word alone is longer. */
export function wrappedRows({ text, width }: { text: string; width: number }) {
  let rows = 1;
  let used = 0;
  for (const word of text.trim().split(WHITESPACE)) {
    const needed = used === 0 ? word.length : used + 1 + word.length;
    if (needed <= width) {
      used = needed;
      continue;
    }

    const isFirstOnRow = used === 0;
    rows += isFirstOnRow ? 0 : 1;
    rows += Math.ceil(word.length / width) - 1;
    used = word.length % width || width;
  }

  return rows;
}

/** Cells that show text, read off the grid once, row by row. */
function shownText(grid: RoomGrid) {
  const isShown = new Uint8Array(grid.rows * grid.columns);
  const petRow = grid.rows - PET_ROWS;
  const petColumn = grid.columns - PET_COLUMNS;
  for (let row = 0; row < grid.rows; row += 1) {
    for (let column = 0; column < grid.columns; column += 1) {
      const isPetProp = row >= petRow - PET_PROP_ROWS && row < petRow && column >= petColumn;
      const isText =
        !isPetProp &&
        !grid.isBlank({
          row,
          column
        });
      isShown[row * grid.columns + column] = isText ? 1 : 0;
    }
  }

  return isShown;
}

/** Whether text shows within `CLEAR_CELLS` of a cell, so the frame never
 *  stands flush against a line of chat. */
function isNearText({
  grid,
  isShown,
  row,
  column
}: {
  grid: RoomGrid;
  isShown: Uint8Array;
  row: number;
  column: number;
}) {
  const lastRow = Math.min(grid.rows - 1, row + CLEAR_CELLS);
  const lastColumn = Math.min(grid.columns - 1, column + CLEAR_CELLS);
  for (let near = Math.max(0, row - CLEAR_CELLS); near <= lastRow; near += 1) {
    for (let across = Math.max(0, column - CLEAR_CELLS); across <= lastColumn; across += 1) {
      if (isShown[near * grid.columns + across] === 1) {
        return true;
      }
    }
  }

  return false;
}

/** Occupied cells (text, the blank cells around it, or the pet's cell)
 *  counted from the top-left, so any rectangle's count is four lookups. */
function occupiedSums(grid: RoomGrid) {
  const stride = grid.columns + 1;
  const sums = new Int32Array((grid.rows + 1) * stride);
  const petRow = grid.rows - PET_ROWS;
  const petColumn = grid.columns - PET_COLUMNS;
  const isShown = shownText(grid);
  for (let row = 0; row < grid.rows; row += 1) {
    let rowCount = 0;
    for (let column = 0; column < grid.columns; column += 1) {
      const isPet = row >= petRow && column >= petColumn;
      const isOccupied =
        isPet ||
        isNearText({
          grid,
          isShown,
          row,
          column
        });
      rowCount += isOccupied ? 1 : 0;
      sums[(row + 1) * stride + column + 1] = sums[row * stride + column + 1] + rowCount;
    }
  }

  return function occupiedIn(box: RoomBox) {
    const bottom = box.row + box.rows;
    const right = box.column + box.columns;
    return (
      sums[bottom * stride + right] -
      sums[box.row * stride + right] -
      sums[bottom * stride + box.column] +
      sums[box.row * stride + box.column]
    );
  };
}

type OccupiedIn = ReturnType<typeof occupiedSums>;

/** How far a box stands from the pet: its bottom-right corner to the spot
 *  above the pet, rows weighted as the taller cells they are. */
function distanceFromPet({ grid, box }: { grid: RoomGrid; box: RoomBox }) {
  const anchorRow = grid.rows - PET_ROWS;
  const anchorColumn = grid.columns - TRAILING_COLUMNS;
  return ROW_WEIGHT * Math.abs(anchorRow - (box.row + box.rows)) + Math.abs(anchorColumn - (box.column + box.columns));
}

/** The blank box of one size nearest the pet, or null where none is blank. */
function nearestBlank({
  grid,
  occupiedIn,
  rows,
  columns
}: {
  grid: RoomGrid;
  occupiedIn: OccupiedIn;
  rows: number;
  columns: number;
}) {
  const lastColumn = grid.columns - TRAILING_COLUMNS - columns;
  let best: RoomBox | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let row = Math.max(0, grid.rows - SEARCHED_ROWS); row + rows <= grid.rows; row += 1) {
    for (let column = 0; column <= lastColumn; column += 1) {
      const box: RoomBox = {
        row,
        column,
        rows,
        columns
      };
      const distance = distanceFromPet({
        grid,
        box
      });
      const isCloserBlank = distance < bestDistance && occupiedIn(box) === 0;
      best = isCloserBlank ? box : best;
      bestDistance = isCloserBlank ? distance : bestDistance;
    }
  }

  return best;
}

/** The blank box nearest the pet that holds `line`, or null where none does. */
export function findRoom({ grid, line }: { grid: RoomGrid; line: string }) {
  const occupiedIn = occupiedSums(grid);
  let best: RoomBox | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const columns of BUBBLE_WIDTHS) {
    const rows =
      wrappedRows({
        text: line,
        width: columns - 2 * INLINE_INSET_COLUMNS
      }) +
      2 * BLOCK_INSET_ROWS;
    const found = nearestBlank({
      grid,
      occupiedIn,
      rows,
      columns
    });
    const distance =
      found === null
        ? Number.POSITIVE_INFINITY
        : distanceFromPet({
            grid,
            box: found
          });
    const isCloser = distance < bestDistance;
    best = isCloser ? found : best;
    bestDistance = isCloser ? distance : bestDistance;
  }

  return best;
}
