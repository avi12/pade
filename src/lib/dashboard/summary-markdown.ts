// The inline Markdown an agent summary may carry - **bold**, *emphasis*,
// `code`, [text](url) links and bare web links - split into pieces the
// dashboard renders as real elements. Never HTML: a summary is model output
// read off another window, so it can't inject markup, and a link is only ever
// an http(s) address.

import { URL_PATTERN } from "@/lib/util/url-pattern";

export const InlineKind = {
  TEXT: "text",
  STRONG: "strong",
  EMPHASIS: "emphasis",
  CODE: "code",
  LINK: "link"
} as const;
type InlineKind = (typeof InlineKind)[keyof typeof InlineKind];

interface InlinePiece {
  kind: InlineKind;
  text: string;
  /** A link's web address. */
  url?: string;
}

/** One pass over the source, each alternative a named group: a code span first
 *  (its content is never read as anything else), then a link, a bare address,
 *  bold before emphasis. */
const INLINE_PATTERN = new RegExp(
  [
    "`(?<code>[^`]+)`",
    "\\[(?<label>[^\\]]+)\\]\\((?<target>https?://[^\\s)]+)\\)",
    `(?<bare>${URL_PATTERN.source})`,
    "\\*\\*(?<strong>[^*]+)\\*\\*",
    "\\*(?<starred>[^*\\s][^*]*)\\*",
    "(?<![\\w])_(?<underscored>[^_\\s][^_]*)_(?![\\w])"
  ].join("|"),
  "g"
);

function pieceOf(groups: Record<string, string | undefined>) {
  const { code, label, target, bare, strong, starred, underscored } = groups;
  if (code !== undefined) {
    return {
      kind: InlineKind.CODE,
      text: code
    };
  }

  if (label !== undefined && target !== undefined) {
    return {
      kind: InlineKind.LINK,
      text: label,
      url: target
    };
  }

  if (bare !== undefined) {
    return {
      kind: InlineKind.LINK,
      text: bare,
      url: bare
    };
  }

  if (strong !== undefined) {
    return {
      kind: InlineKind.STRONG,
      text: strong
    };
  }

  return {
    kind: InlineKind.EMPHASIS,
    text: starred ?? underscored ?? ""
  };
}

/** Split a summary into its plain and formatted pieces, in order. */
export function inlineMarkdown(source: string) {
  const pieces: InlinePiece[] = [];
  let cursor = 0;
  for (const match of source.matchAll(INLINE_PATTERN)) {
    if (match.index > cursor) {
      pieces.push({
        kind: InlineKind.TEXT,
        text: source.slice(cursor, match.index)
      });
    }

    pieces.push(pieceOf(match.groups ?? {}));
    cursor = match.index + match[0].length;
  }

  if (cursor < source.length) {
    pieces.push({
      kind: InlineKind.TEXT,
      text: source.slice(cursor)
    });
  }

  return pieces;
}
