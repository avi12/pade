// Claude Code's own auto-compaction window, read from its global settings. A
// window under one million tokens means Claude compacts long before PADE's
// handoff threshold matters, so auto-handoff stands down unless the user turned
// it on themselves (`effective.autoHandoff`, the one place that decides).

import { Command, sendMessage } from "@/lib/ipc/messaging";

/** Claude's default window, and the size below which handoff is auto turned off. */
export const FULL_CONTEXT_WINDOW_TOKENS = 1_000_000;

const claudeCompaction = $state<{ windowTokens: number | null }>({ windowTokens: null });

/** Whether Claude is set to compact below a full window. */
export function isCompactionEarly() {
  const { windowTokens } = claudeCompaction;
  return windowTokens !== null && windowTokens < FULL_CONTEXT_WINDOW_TOKENS;
}

/** Re-read Claude's setting; never rejects, a failed read keeps the last answer. */
export async function refreshClaudeCompaction() {
  try {
    claudeCompaction.windowTokens = await sendMessage(Command.CLAUDE_AUTO_COMPACT_WINDOW);
  } catch (error) {
    console.warn("pade: could not read Claude's auto-compact window", error);
  }
}
