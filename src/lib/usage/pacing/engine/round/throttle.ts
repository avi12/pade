// What a round's throttle asks of one session, and how the session's pacing
// control file holds it.

import type { ThrottledSession } from "@/lib/usage/pacing/engine/round/account-round-messages";

/** Whether a throttle asks anything of its session. */
export function isThrottling(throttle: Pick<ThrottledSession, "isBlockingSpawns" | "subagents">) {
  return throttle.isBlockingSpawns || throttle.subagents.length > 0;
}

/** A throttle as the session's control file holds it. */
export function controlThrottle(throttle: Pick<ThrottledSession, "isBlockingSpawns" | "subagents">) {
  return {
    isBlockingSpawns: throttle.isBlockingSpawns,
    subagents: Object.fromEntries(throttle.subagents.map(subagent => [subagent.id, subagent.step]))
  };
}
