// What usage pacing already holds back on a session, in the shape the resource
// headroom needs to stay out of its way (lib/system/headroom/headroom-policy).

import { pacingStatus, sessionThrottle } from "@/lib/stores/usage/pacingStatus.svelte";
import { SubagentStepKind } from "@/lib/types/pacing";

/** Whether pacing has stopped the session or blocks it from starting subagents,
 *  and how many of its subagents pacing already told to wrap up (reactive). */
export function pacingHoldOn(id: string) {
  const throttle = sessionThrottle(id);
  const subagents = throttle?.subagents ?? [];
  const wrappingUp = subagents.filter(({ step }) => step.step === SubagentStepKind.enum.wrapUp).length;
  return {
    isStopped: pacingStatus(id)?.isStopped === true,
    isBlockingSpawns: throttle?.isBlockingSpawns === true,
    wrappingUp
  };
}
