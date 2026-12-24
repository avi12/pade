// Waiting for input to settle before acting on it: one home for the timer, so a
// burst of saves or keystrokes runs the work once, and a probe that fails lands
// on a stated fallback instead of an unhandled rejection inside a timer.

import { settledValue } from "@/lib/util/async/settled";

/**
 * A task run once `delayMilliseconds` pass without another `schedule` call.
 * Nothing awaits the timer, so the task owns its errors.
 * `cancel` drops a pending run, for a component's teardown.
 */
export function debounced({ task, delayMilliseconds }: { task: () => Promise<void>; delayMilliseconds: number }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
  }

  return {
    schedule() {
      cancel();
      timer = setTimeout(task, delayMilliseconds);
    },
    cancel
  };
}

/**
 * Probe once input has been quiet for `delayMilliseconds`, then hand the answer
 * (or `fallback` when the probe rejects) to `onSettled`. Returns the teardown
 * for an `$effect`: it cancels the wait and drops an answer still in flight, so
 * a probe for superseded input never lands.
 */
export function probeWhenQuiet<T>({
  probe,
  fallback,
  delayMilliseconds,
  onSettled
}: {
  probe: () => Promise<T>;
  fallback: T;
  delayMilliseconds: number;
  onSettled: (answer: T) => void;
}) {
  let isCancelled = false;
  const timer = setTimeout(async () => {
    const answer = await settledValue({
      promise: probe(),
      fallback
    });
    if (!isCancelled) {
      onSettled(answer);
    }
  }, delayMilliseconds);
  return () => {
    isCancelled = true;
    clearTimeout(timer);
  };
}
