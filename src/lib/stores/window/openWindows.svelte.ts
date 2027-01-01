// The open PADE windows, one owner per window: the top bar's menu, the left
// rail, the picker and the agents board all read these rows instead of each
// fetching `window_list` on its own. The list is invalidated by
// WINDOWS_CHANGED (subscribed before the first read, so no change is missed),
// refetched one run at a time, and a list asked for before the latest
// invalidation is dropped, so a stale answer landing late never hides a window.

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import type { WindowInfo } from "@/lib/types/window";
import { coalesced } from "@/lib/util/async/coalesce";
import { latestOnly } from "@/lib/util/async/latest-only";
import { windowRowsInOrder } from "@/lib/workspace/switcher/switcher-rows";

/** Wraps the moment fresh rows replace the old ones (a view transition). */
type Present = (apply: () => Promise<void>) => Promise<void>;

async function applyDirectly(apply: () => Promise<void>) {
  await apply();
}

export function createOpenWindows() {
  let rows = $state.raw<WindowInfo[]>([]);
  let isLoaded = $state(false);
  let invalidation = 0;
  let trackers = 0;
  let subscription: MessageSubscription | undefined;
  let present: Present = applyDirectly;
  const settle = latestOnly();

  async function readRows() {
    const askedAt = invalidation;
    try {
      return await settle({
        promise: sendMessage(Command.WINDOW_LIST),
        isCurrent: () => askedAt === invalidation
      });
    } catch (error) {
      console.warn("pade: keeping the last-known open windows", error);
      return { isFresh: false } as const;
    }
  }

  const refetch = coalesced(async () => {
    const answer = await readRows();
    if (!answer.isFresh) {
      return;
    }

    await present(async () => {
      rows = answer.value;
      isLoaded = true;
    });
  });

  /** Mark the rows stale and read them again; an answer already in flight is dropped. */
  async function invalidate() {
    invalidation += 1;
    await refetch();
  }

  async function startListening(own: MessageSubscription) {
    try {
      await own.ready();
    } catch (error) {
      console.warn("pade: could not follow the open windows", error);
    }

    const isStillOwn = subscription === own;
    if (isStillOwn) {
      await invalidate();
    }
  }

  /** Keep the rows live while the caller is mounted; returns its teardown. */
  function track() {
    trackers += 1;

    if (trackers === 1) {
      const own = onMessage(EventType.WINDOWS_CHANGED, invalidate);
      subscription = own;
      queueMicrotask(async () => await startListening(own));
    }

    let isTracking = true;
    return () => {
      if (!isTracking) {
        return;
      }

      isTracking = false;
      trackers -= 1;

      if (trackers === 0) {
        subscription?.();
        subscription = undefined;
      }
    };
  }

  /** Show a new order at once, persist it, then settle on the backend's truth. */
  async function reorder(labels: string[]) {
    invalidation += 1;
    rows = windowRowsInOrder({
      windowRows: rows,
      order: labels
    });
    await sendMessage(Command.WINDOW_REORDER, { labels });
    await invalidate();
  }

  /** Route row replacements through `wrap` (one presenter at a time); returns its teardown. */
  function presentWith(wrap: Present) {
    present = wrap;
    return () => {
      const isStillPresenter = present === wrap;
      if (isStillPresenter) {
        present = applyDirectly;
      }
    };
  }

  return {
    get rows() {
      return rows;
    },
    /** Whether a list has landed yet, so "not listed" can mean "closed". */
    get isLoaded() {
      return isLoaded;
    },
    track,
    invalidate,
    reorder,
    presentWith
  };
}

/** This window's one view of the open windows. */
export const openWindows = createOpenWindows();
