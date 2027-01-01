// The one owner of this window's `watch_dirs` slot. The backend keeps a single
// watched set per window and each send replaces it, so the picker and the left
// rail each register their folders here and the union is what gets sent: one
// consumer arming or letting go never wipes the other's watch.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { coalesced } from "@/lib/util/async/coalesce";

interface WatchRequest {
  dirs: readonly string[];
  /** Told when the union could not be armed while this request is registered. */
  onError: (error: unknown) => void;
}

export function createWatchedDirectories() {
  const requests = new Set<WatchRequest>();
  let lastSent: string | undefined;

  function union() {
    const dirs = new Set<string>();
    for (const request of requests) {
      for (const dir of request.dirs) {
        dirs.add(dir);
      }
    }

    return [...dirs].toSorted();
  }

  const sync = coalesced(async () => {
    // Let a teardown and the re-registration after it land first, so a
    // consumer swapping its folders never sends the set without them.
    await Promise.resolve();
    const dirs = union();
    const key = dirs.join("\n");
    const isUnchanged = key === lastSent;
    if (isUnchanged) {
      return;
    }

    lastSent = key;
    try {
      await sendMessage(Command.WATCH_DIRS, { dirs });
    } catch (error) {
      lastSent = undefined;
      for (const request of requests) {
        request.onError(error);
      }
    }
  });

  return function watchDirectories(request: WatchRequest) {
    const own = { ...request };
    requests.add(own);
    queueMicrotask(async () => await sync());
    return () => {
      requests.delete(own);
      queueMicrotask(async () => await sync());
    };
  };
}

/** Watch `dirs` alongside every other registered request in this window;
 *  returns the teardown that lets them go. */
export const watchDirectories = createWatchedDirectories();
