// Keep something outside the app (the backend, the OS window) in step with a
// value that keeps changing: one send in flight at a time, coalesced to the
// newest value, and sent again once the value changed while a send ran. The
// home for an effect that pushes its state out, so no two sends of one value
// interleave and an older value never lands after a newer one.

import { coalesced } from "@/lib/util/async/coalesce";

/**
 * A sink for `send`. `push(value)` schedules the newest value and returns a
 * teardown that withdraws it while it is still unsent, so an effect can
 * return it directly: `$effect(() => sync.push(read()))`. The send starts on
 * a microtask, outside the effect, so nothing `send` reads is tracked.
 */
export function syncLatest<Value>(send: (value: Value) => Promise<void>) {
  let pending: { value: Value } | undefined;

  const flush = coalesced(async () => {
    const next = pending;
    pending = undefined;

    if (next === undefined) {
      return;
    }

    await send(next.value);
  });

  function push(value: Value) {
    const entry = { value };
    pending = entry;
    queueMicrotask(async () => await flush());
    return function withdraw() {
      const isStillUnsent = pending === entry;
      if (isStillUnsent) {
        pending = undefined;
      }
    };
  }

  return { push };
}
