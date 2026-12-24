// Maps an agent id to its brand glyph in the icon set, falling back to the
// generic terminal mark for an agent with no brand icon.
import type { IconName } from "@/lib/icon-name";
import { AgentId } from "@/lib/agent/agent-id";

// Each agent's own brand mark. Unlike the stroke-based UI icons, these are filled
// glyphs - the SVGs carry their own `fill="currentColor" stroke="none"`. Aider has
// no distinct brand icon, so it isn't mapped and falls through to the terminal mark.
const AGENT_ICONS = new Map<string, IconName>([
  [AgentId.CLAUDE, "claude"],
  [AgentId.CODEX, "codex"],
  [AgentId.COPILOT, "copilot"],
  [AgentId.GROK, "grok"],
  [AgentId.ANTIGRAVITY, "antigravity"],
  [AgentId.CURSOR, "cursor"],
  [AgentId.OPENCODE, "opencode"]
] satisfies [AgentId, IconName][]);
const FALLBACK_ICON: IconName = "terminal";

/** A known agent's own glyph, else the generic terminal mark. */
export function agentIconName(agentId: string) {
  return AGENT_ICONS.get(agentId) ?? FALLBACK_ICON;
}
