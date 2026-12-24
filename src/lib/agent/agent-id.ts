// The closed set of agent ids, mirroring the ids in src-tauri/src/agents.rs.
// Every module that names an agent compares against these members, so no bare
// id string literal leaks out.

export const AgentId = {
  CLAUDE: "claude",
  CODEX: "codex",
  COPILOT: "copilot",
  GROK: "grok",
  ANTIGRAVITY: "antigravity",
  CURSOR: "cursor",
  OPENCODE: "opencode",
  AIDER: "aider"
} as const;
export type AgentId = (typeof AgentId)[keyof typeof AgentId];
