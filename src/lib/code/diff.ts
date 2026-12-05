// Shared unified-diff pipeline (DRY - the Change Feed and the Git panel both
// render diffs). Pure, dependency-free: classify each line of a `git diff` body
// and derive the side-by-side rows for a split view. The git-free generator that
// turns two whole texts into the same unified-diff string this parser reads lives
// beside it in `diff-unified`.

/** What a single diff line represents. One authoritative set, no bare strings. */
export const DiffKind = {
  CONTEXT: "context",
  ADDED: "add",
  REMOVED: "del",
  /** Hunk headers (@@ …) and file meta (diff/index/---/+++) - rendered muted. */
  META: "meta"
} as const;
export type DiffKind = (typeof DiffKind)[keyof typeof DiffKind];

export interface DiffLine {
  text: string;
  kind: DiffKind;
  /** 1-based line number in the OLD file for del/context lines; undefined for
   *  additions, hunk headers, and file meta. Drives the diff gutter's old column. */
  oldLine?: number;
  /** 1-based line number in the NEW file for add/context lines; undefined for
   *  deletions, hunk headers, and file meta. Lets a reveal open at that line, and
   *  drives the diff gutter's new column. */
  newLine?: number;
}

/** One row of a side-by-side (split) view: either a full-width hunk header, or a
 *  left (old) / right (new) cell pair. `is*Filled` marks the wash-tinted side. */
interface SplitRow {
  isHunk: boolean;
  hunkText: string;
  left: string;
  isLeftFilled: boolean;
  right: string;
  isRightFilled: boolean;
  /** Old-file line for the left (old) side - drives the split gutter's old column. */
  oldLine?: number;
  /** New-file line for the right (new) side - lets a click open at that line, and
   *  drives the split gutter's new column. */
  newLine?: number;
}

const META_PREFIXES = ["diff ", "index ", "--- ", "+++ ", "new file", "deleted file", "rename ", "similarity "];
/** The git unified-diff line markers, shared with the `diff-unified` generator so
 *  both sides read the same vocabulary from one home. */
export const HUNK_MARKER = "@@";
export const ADDED_MARKER = "+";
export const REMOVED_MARKER = "-";
export const CONTEXT_MARKER = " ";
const LINE_MARKER = /^[+\-\s]/;

function classify(line: string) {
  const isHunkHeader = line.startsWith(HUNK_MARKER);
  const isFileMeta = META_PREFIXES.some(prefix => line.startsWith(prefix));
  if (isHunkHeader || isFileMeta) {
    return DiffKind.META;
  }

  if (line.startsWith(ADDED_MARKER)) {
    return DiffKind.ADDED;
  }

  if (line.startsWith(REMOVED_MARKER)) {
    return DiffKind.REMOVED;
  }

  return DiffKind.CONTEXT;
}

// A hunk header - `@@ -old,n +new,n @@` - where capture 1 is the old file's and
// capture 2 the new file's starting line, from which we count lines forward.
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Parse a raw `git diff` body into classified lines (trailing blank dropped).
 *  Context lines carry both 1-based line numbers, additions the new-file number,
 *  deletions the old-file number - the diff gutter reads them per side. */
export function parseDiff(raw: string) {
  const lines = raw.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }

  let oldLine = 0; // 0 until the first hunk header sets the old-file cursor
  let newLine = 0; // 0 until the first hunk header sets the new-file cursor
  return lines.map(text => {
    const kind = classify(text);
    if (kind === DiffKind.META) {
      const header = HUNK_HEADER.exec(text);
      if (header) {
        oldLine = Number(header[1]);
        newLine = Number(header[2]);
      }

      return {
        text,
        kind
      };
    }

    // Deletions exist only in the old file; additions only in the new; context
    // in both. Advance each side's cursor only where the line is present there.
    if (kind === DiffKind.REMOVED) {
      const number = oldLine;
      oldLine += 1;
      return number > 0
        ? {
            text,
            kind,
            oldLine: number
          }
        : {
            text,
            kind
          };
    }

    if (kind === DiffKind.ADDED) {
      const number = newLine;
      newLine += 1;
      return number > 0
        ? {
            text,
            kind,
            newLine: number
          }
        : {
            text,
            kind
          };
    }

    const oldNumber = oldLine;
    const newNumber = newLine;
    oldLine += 1;
    newLine += 1;
    return newNumber > 0
      ? {
          text,
          kind,
          oldLine: oldNumber,
          newLine: newNumber
        }
      : {
          text,
          kind
        };
  });
}

/** The new-file line of the first added line (else the first line that exists in
 *  the new file) - where a "reveal in editor" click should land. */
export function firstChangedLine(lines: DiffLine[]) {
  const firstAdd = lines.find(line => line.kind === DiffKind.ADDED && line.newLine !== undefined);
  return (firstAdd ?? lines.find(line => line.newLine !== undefined))?.newLine;
}

/** Drop the leading +/-/space marker so split cells show clean source. */
function stripMarker(text: string) {
  return text.replace(LINE_MARKER, "");
}

/** Turn classified lines into side-by-side rows (naive per-line pairing, like the
 *  canvas): additions on the right, deletions on the left, context on both. */
export function toSplitRows(lines: DiffLine[]) {
  return lines.map(line => {
    const blank: SplitRow = {
      isHunk: false,
      hunkText: "",
      left: "",
      isLeftFilled: false,
      right: "",
      isRightFilled: false
    };
    if (line.kind === DiffKind.META) {
      return {
        ...blank,
        isHunk: true,
        hunkText: line.text
      };
    }

    const source = stripMarker(line.text);
    if (line.kind === DiffKind.ADDED) {
      return {
        ...blank,
        right: source,
        isRightFilled: true,
        newLine: line.newLine
      };
    }

    if (line.kind === DiffKind.REMOVED) {
      return {
        ...blank,
        left: source,
        isLeftFilled: true,
        oldLine: line.oldLine
      };
    }

    return {
      ...blank,
      left: source,
      right: source,
      oldLine: line.oldLine,
      newLine: line.newLine
    };
  });
}
