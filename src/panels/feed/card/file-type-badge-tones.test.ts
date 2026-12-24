import { describe, expect, it } from "vitest";

import { FileTone } from "@/lib/feed/filter/file-type/badge-model";

// The tone names live in FileTone, their colours in FileTypeBadge's `.tone-*`
// rules. A tone without a rule would silently fall back to the grey default,
// so the two lists are held equal here.
const BADGE_SOURCES: Record<string, string> = import.meta.glob("/src/panels/feed/card/FileTypeBadge.svelte", {
  query: "?raw",
  import: "default",
  eager: true
});
const TONE_RULE = /\.tone-([a-z0-9-]+)\s*\{/g;

function styledTones() {
  const source = Object.values(BADGE_SOURCES).join("");
  return new Set([...source.matchAll(TONE_RULE)].map(match => match[1]));
}

describe("FileTypeBadge tones", () => {
  it("styles every FileTone and nothing else", () => {
    expect(styledTones()).toEqual(new Set(Object.values(FileTone)));
  });
});
