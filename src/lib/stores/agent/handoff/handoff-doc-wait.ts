// Waiting for a handoff doc to land on disk: the change feed and a direct disk
// poll race, and whichever sees the doc first ends the wait. Read by the doc
// request (handoff-doc-request) before it ends the old session.

import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import type { HandoffTimers } from "@/lib/stores/agent/handoff/handoff-timers";
import { settledValue } from "@/lib/util/async/settled";

// Generous: an agent at a near-full context writes its handoff slowly, and a
// timeout that beats the write used to strand the successor without a doc.
const HANDOFF_DOC_TIMEOUT_MS = 300_000;
const HANDOFF_SETTLE_MS = 3_000;
// How often to stat the handoff doc on disk while waiting - the reliable detector
// for a doc the change feed ignores (so the cycle proceeds seconds after the
// write, not on the full timeout).
const HANDOFF_DOC_POLL_MS = 1_000;

/** One direct look at the disk. A failed probe reads as "not there yet", the
 *  answer every caller already falls back on. */
export async function isFileOnDisk(path: string) {
  const probe = await settledValue({
    promise: sendMessage(Command.WORKSPACE_PROBE_PATH, { path }),
    fallback: null
  });
  return probe?.isFile === true;
}

// Resolve `true` once the doc named `name` exists in the project, `false` when
// the deadline passes without it. Two detectors race: the watcher's change
// event (fast, but SILENT for a doc the feed ignores - a gitignored
// `continue-*.md` never emits, which used to strand the cycle on the full
// timeout), and a direct disk poll (authoritative regardless of ignore rules).
// Whichever sees it first wins.
export function waitForFile({
  timers,
  isStillOpen,
  sessionId,
  docPath,
  name
}: {
  timers: HandoffTimers;
  isStillOpen: (sessionId: string) => boolean;
  sessionId: string;
  docPath: string;
  name: string;
}) {
  const { pendingUnlistens, trackTimer, clearTrackedTimer } = timers;
  return new Promise<boolean>(resolve => {
    const target = name.toLowerCase();
    let isFinished = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    // Listening starts here and now, so the teardown below stops it even when
    // the wait ends before the backend has confirmed the listener.
    const subscription = onMessage(EventType.FEED_CHANGE, ({ data: event }) => {
      const isTarget = event.path.replaceAll("\\", "/").toLowerCase().endsWith(target);
      const isAwaitedChange = isWaiting() && isTarget;
      if (!isAwaitedChange) {
        return;
      }

      // Restart the short settle window on each matching change; finish only
      // fires once it goes quiet (or the deadline hits first).
      clearTrackedTimer(settleTimer);
      settleTimer = trackTimer({
        handler: () => finish(true),
        delayMs: HANDOFF_SETTLE_MS
      });
    });
    pendingUnlistens.add(subscription);
    // Over once finished, or once the controller's dispose() dropped the
    // listener: either way no detector may arm another timer.
    function isWaiting() {
      return !isFinished && pendingUnlistens.has(subscription);
    }

    // Single teardown path, taken once: drop the listener and every timer, then
    // resolve. Every exit (match, settle, poll, timeout) comes through here, and
    // a detector still in flight sees `isFinished` and stands down.
    function finish(isFound: boolean) {
      if (isFinished) {
        return;
      }

      isFinished = true;
      pendingUnlistens.delete(subscription);
      subscription();
      for (const timer of [deadlineTimer, settleTimer, pollTimer]) {
        clearTrackedTimer(timer);
      }

      resolve(isFound);
    }

    // Read by finish() only at call time (a timer fires well after this line),
    // so a const in the closure is safe.
    const deadlineTimer = trackTimer({
      handler: () => finish(false),
      delayMs: HANDOFF_DOC_TIMEOUT_MS
    });

    // Authoritative fallback: stat the doc on disk on a slow tick, so a doc the
    // watcher never reports (ignored path) is still caught within a poll. A
    // session closed meanwhile ends the wait, rather than leaving its status
    // line up for the whole timeout.
    async function pollDisk() {
      if (!isWaiting()) {
        return;
      }

      if (!isStillOpen(sessionId)) {
        finish(false);
        return;
      }

      const isOnDisk = await isFileOnDisk(docPath);
      if (!isWaiting()) {
        return;
      }

      if (isOnDisk) {
        finish(true);
        return;
      }

      pollTimer = trackTimer({
        handler: pollDisk,
        delayMs: HANDOFF_DOC_POLL_MS
      });
    }

    pollTimer = trackTimer({
      handler: pollDisk,
      delayMs: HANDOFF_DOC_POLL_MS
    });
  });
}
