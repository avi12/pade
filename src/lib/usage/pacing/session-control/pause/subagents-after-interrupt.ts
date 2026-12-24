// Whether sub agents outlived an interrupt, so the session must be asked to
// stop them. Pure; lib/stores/usage/pacingInterrupt runs it.

/** How long after the keys a stopped subagent may still write its last line. */
const INTERRUPT_SETTLE_MS = 3000;

export function isStillRunningAfterInterrupt({
  subagents,
  hasBackgroundAgents,
  interruptedAt
}: {
  subagents: readonly { writtenAt: number }[];
  /** The agent's own report that background agents run. */
  hasBackgroundAgents: boolean;
  interruptedAt: number;
}) {
  return hasBackgroundAgents || subagents.some(subagent => subagent.writtenAt > interruptedAt + INTERRUPT_SETTLE_MS);
}
