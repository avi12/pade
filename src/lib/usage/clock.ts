// The one clock every usage countdown reads ("resets in 3h 30m", "back at 4
// pm"). Reading it inside a `$derived` or the template subscribes, so the
// countdown re-derives on each tick instead of freezing at the moment it was
// first drawn; it ticks only while something on screen reads it.
import { createSubscriber } from "svelte/reactivity";

/** Minute-granular countdowns stay honest at a half-minute tick, a thirtieth
 *  of the repaints a per-second one would force. */
const MINUTE_TICK_MS = 30_000;
const SECOND_TICK_MS = 1000;

function createClock(tickMs: number) {
  const subscribe = createSubscriber(update => {
    const timer = setInterval(update, tickMs);
    return () => clearInterval(timer);
  });
  return function now() {
    subscribe();
    return Date.now();
  };
}

/** The current time, ticking every half minute while read reactively. */
export const minuteTime = createClock(MINUTE_TICK_MS);

/** The current time, ticking every second while read reactively - for a
 *  countdown that shows seconds. */
export const secondTime = createClock(SECOND_TICK_MS);
