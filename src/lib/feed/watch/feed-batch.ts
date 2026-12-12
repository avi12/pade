import { cappedFeed } from "@/lib/feed/watch/feed-cap";
import type { ChangeEvent } from "@/lib/types/feed";

/** How long arriving changes gather before the feed takes them in one go. An
 *  agent writing files fires them in bursts; every landing rebuilt the whole
 *  list and everything derived from it (the groups, the cards, the board). */
export const FEED_BATCH_MS = 100;

/** `current` (newest first) with `arrived` (oldest first, as they landed) put in
 *  front, capped. A file is ignored or not as a whole, and the newest change
 *  knows best: its mark goes to every earlier change of the same file. */
export function foldBatch({ current, arrived }: { current: readonly ChangeEvent[]; arrived: readonly ChangeEvent[] }) {
  const newestFirst = arrived.toReversed();
  const newestMarks = new Map<string, boolean>();
  for (const event of newestFirst) {
    if (!newestMarks.has(event.path)) {
      newestMarks.set(event.path, event.isIgnored);
    }
  }

  function remarked(event: ChangeEvent) {
    const mark = newestMarks.get(event.path);
    const isMarkedOtherwise = mark !== undefined && mark !== event.isIgnored;
    return isMarkedOtherwise
      ? {
          ...event,
          isIgnored: mark
        }
      : event;
  }

  return cappedFeed([...newestFirst.map(event => remarked(event)), ...current.map(event => remarked(event))]);
}
