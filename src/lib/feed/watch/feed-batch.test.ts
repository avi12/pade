import { describe, expect, it } from "vitest";

import { foldBatch } from "@/lib/feed/watch/feed-batch";
import { ChangeKind } from "@/lib/types/feed";
import type { ChangeEvent } from "@/lib/types/feed";

function change({ id, path, isIgnored = false }: { id: string; path: string; isIgnored?: boolean }) {
  return {
    id,
    root: "C:/repo",
    path,
    kind: ChangeKind.enum.modified,
    added: 1,
    removed: 0,
    summary: "",
    ts: 0,
    isIgnored
  } satisfies ChangeEvent;
}

describe("foldBatch", () => {
  it("puts the arrivals in front, newest first", () => {
    const old = change({
      id: "old",
      path: "a"
    });
    const first = change({
      id: "first",
      path: "b"
    });
    const second = change({
      id: "second",
      path: "c"
    });
    expect(
      foldBatch({
        current: [old],
        arrived: [first, second]
      }).map(event => event.id)
    ).toEqual(["second", "first", "old"]);
  });

  it("gives every earlier change of a file the mark of its newest change", () => {
    const earlier = change({
      id: "earlier",
      path: "same",
      isIgnored: true
    });
    const newest = change({
      id: "newest",
      path: "same"
    });
    const folded = foldBatch({
      current: [earlier],
      arrived: [newest]
    });
    expect(folded.map(event => event.isIgnored)).toEqual([false, false]);
  });
});
