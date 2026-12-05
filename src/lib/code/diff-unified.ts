// Unified-diff generation (DRY with the parser in `diff`). The Change Feed's
// preview is git-free: the backend hands over two whole texts (a first-touch
// baseline and the current file) and this turns them into the same unified-diff
// string `parseDiff` already reads, so the render path is shared with git diffs
// and needs no diff dependency.

import { ADDED_MARKER, CONTEXT_MARKER, HUNK_MARKER, REMOVED_MARKER } from "@/lib/code/diff";

/** What happened to one line going from `before` to `after`. One authoritative
 *  set, no bare strings. */
const LineOp = {
  KEEP: "keep",
  INSERT: "insert",
  DELETE: "delete"
} as const;
type LineOp = (typeof LineOp)[keyof typeof LineOp];

interface LineChange {
  operation: LineOp;
  text: string;
}

/** Lines of surrounding context kept around each change, matching git's default. */
const DIFF_CONTEXT = 3;

/** Beyond this many DP cells (rows × columns of the *changed* middle region),
 *  skip the line-level LCS and treat the region as a wholesale replace. Bounds
 *  the worst case (two large, wholly different files) to a fixed budget; the
 *  common "edit a few lines in a big file" case never reaches it because the
 *  shared prefix and suffix are peeled off first. */
const MAX_DIFF_CELLS = 4_000_000;

/** Split text into lines, treating a file as newline-terminated: a trailing
 *  newline adds no spurious empty final line, and empty text is zero lines (so an
 *  empty baseline diffs as a pure addition). Mirrors Rust's `str::lines`, keeping
 *  the two sides of a baseline diff consistent. */
function splitLines(text: string) {
  if (text === "") {
    return [];
  }

  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }

  return lines;
}

/** The line-level edit script for a wholly-different region: every old line
 *  removed, then every new line inserted. The fallback when the region is too
 *  large to align, and the base case when one side is empty. */
function replaceChanges({ before, after }: { before: string[]; after: string[] }) {
  return [
    ...before.map(text => ({
      operation: LineOp.DELETE,
      text
    })),
    ...after.map(text => ({
      operation: LineOp.INSERT,
      text
    }))
  ];
}

/** The LCS table for two regions: `lengths[iBefore][iAfter]` is the length of
 *  the longest common subsequence of `before[iBefore..]` and `after[iAfter..]`. */
function lcsLengths({ before, after }: { before: string[]; after: string[] }) {
  const lengths = Array.from({ length: before.length + 1 }, () => Array.from({ length: after.length + 1 }, () => 0));
  for (let iBefore = before.length - 1; iBefore >= 0; iBefore -= 1) {
    for (let iAfter = after.length - 1; iAfter >= 0; iAfter -= 1) {
      lengths[iBefore][iAfter] =
        before[iBefore] === after[iAfter]
          ? lengths[iBefore + 1][iAfter + 1] + 1
          : Math.max(lengths[iBefore + 1][iAfter], lengths[iBefore][iAfter + 1]);
    }
  }

  return lengths;
}

/** Walk the LCS table from the top-left, keeping shared lines and preferring a
 *  delete over an insert on a tie, then flush whatever either side has left. */
function backtrackChanges({ before, after, lengths }: { before: string[]; after: string[]; lengths: number[][] }) {
  const changes: LineChange[] = [];
  let iBefore = 0;
  let iAfter = 0;
  while (iBefore < before.length && iAfter < after.length) {
    if (before[iBefore] === after[iAfter]) {
      changes.push({
        operation: LineOp.KEEP,
        text: before[iBefore]
      });
      iBefore += 1;
      iAfter += 1;
      continue;
    }

    const isDeleteNoWorse = lengths[iBefore + 1][iAfter] >= lengths[iBefore][iAfter + 1];
    if (isDeleteNoWorse) {
      changes.push({
        operation: LineOp.DELETE,
        text: before[iBefore]
      });
      iBefore += 1;
      continue;
    }

    changes.push({
      operation: LineOp.INSERT,
      text: after[iAfter]
    });
    iAfter += 1;
  }

  return [
    ...changes,
    ...replaceChanges({
      before: before.slice(iBefore),
      after: after.slice(iAfter)
    })
  ];
}

/** Align two changed regions by longest common subsequence (classic DP +
 *  backtrack), or fall back to a wholesale replace when the region is too large. */
function middleChanges({ before, after }: { before: string[]; after: string[] }) {
  const isEitherEmpty = before.length === 0 || after.length === 0;
  const isTooLarge = before.length * after.length > MAX_DIFF_CELLS;
  if (isEitherEmpty || isTooLarge) {
    return replaceChanges({
      before,
      after
    });
  }

  return backtrackChanges({
    before,
    after,
    lengths: lcsLengths({
      before,
      after
    })
  });
}

/** The full edit script from `before` to `after`, peeling the shared prefix and
 *  suffix off as context before aligning only the region that differs. */
function lineChanges({ before, after }: { before: string[]; after: string[] }) {
  let head = 0;
  const sharedLimit = Math.min(before.length, after.length);
  while (head < sharedLimit && before[head] === after[head]) {
    head += 1;
  }

  let tail = 0;
  const tailLimit = sharedLimit - head;
  while (tail < tailLimit && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
    tail += 1;
  }

  const middle = middleChanges({
    before: before.slice(head, before.length - tail),
    after: after.slice(head, after.length - tail)
  });

  return [
    ...before.slice(0, head).map(text => ({
      operation: LineOp.KEEP,
      text
    })),
    ...middle,
    ...before.slice(before.length - tail).map(text => ({
      operation: LineOp.KEEP,
      text
    }))
  ];
}

/** A change tagged with its 1-based line number on each side: `oldLine` is real
 *  for keep/delete, `newLine` for keep/insert (the other is the position it sits
 *  at). Lets the hunk header read its start and counts straight off the run. */
interface PlacedChange extends LineChange {
  oldLine: number;
  newLine: number;
}

const OPERATION_MARKERS: Record<LineOp, string> = {
  [LineOp.KEEP]: CONTEXT_MARKER,
  [LineOp.INSERT]: ADDED_MARKER,
  [LineOp.DELETE]: REMOVED_MARKER
};

/** The `@@ -old,n +new,n @@` header for one hunk. A side with no lines starts at
 *  0 (git's convention for a pure addition or deletion), which `parseDiff` reads
 *  as "no new-file cursor" for that side. */
function hunkHeader(hunk: PlacedChange[]) {
  const oldLines = hunk.filter(change => change.operation !== LineOp.INSERT);
  const newLines = hunk.filter(change => change.operation !== LineOp.DELETE);
  const oldStart = oldLines.length > 0 ? oldLines[0].oldLine : 0;
  const newStart = newLines.length > 0 ? newLines[0].newLine : 0;
  return `${HUNK_MARKER} -${oldStart},${oldLines.length} +${newStart},${newLines.length} ${HUNK_MARKER}`;
}

/** Generate a git-style unified diff between two whole texts - the Change Feed's
 *  git-free preview (session baseline vs current content). Groups changes into
 *  hunks with up to `DIFF_CONTEXT` lines of surrounding context and emits the
 *  `@@` headers `parseDiff` reads, so the shared parse+render path draws it.
 *  Returns "" when the texts are identical (the card shows "No preview"). */
export function unifiedDiff({ before, after }: { before: string; after: string }) {
  const changes = lineChanges({
    before: splitLines(before),
    after: splitLines(after)
  });

  let oldLine = 0;
  let newLine = 0;
  const placed: PlacedChange[] = changes.map(change => {
    if (change.operation !== LineOp.INSERT) {
      oldLine += 1;
    }

    if (change.operation !== LineOp.DELETE) {
      newLine += 1;
    }

    return {
      ...change,
      oldLine,
      newLine
    };
  });

  // Keep every changed line, plus the context window around each - an untouched
  // line survives only when it sits within `DIFF_CONTEXT` of some change.
  const kept = Array.from({ length: placed.length }, () => false);
  let isAnyChange = false;
  for (const [i, change] of placed.entries()) {
    if (change.operation === LineOp.KEEP) {
      continue;
    }

    isAnyChange = true;
    const from = Math.max(0, i - DIFF_CONTEXT);
    const to = Math.min(placed.length - 1, i + DIFF_CONTEXT);
    for (let cursor = from; cursor <= to; cursor += 1) {
      kept[cursor] = true;
    }
  }

  if (!isAnyChange) {
    return "";
  }

  // Emit each contiguous run of kept lines as one hunk.
  const lines: string[] = [];
  let iStart = 0;
  while (iStart < placed.length) {
    if (!kept[iStart]) {
      iStart += 1;
      continue;
    }

    let iEnd = iStart;
    while (iEnd + 1 < placed.length && kept[iEnd + 1]) {
      iEnd += 1;
    }

    const hunk = placed.slice(iStart, iEnd + 1);
    lines.push(hunkHeader(hunk));
    for (const change of hunk) {
      lines.push(OPERATION_MARKERS[change.operation] + change.text);
    }

    iStart = iEnd + 1;
  }

  return lines.join("\n");
}
