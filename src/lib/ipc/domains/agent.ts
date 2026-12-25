import { NO_REPLY } from "@/lib/ipc/domains/no-reply";
import {
  Agent,
  BuddySpeech,
  ClaudeKeybindings,
  McpChange,
  ModelOption,
  NamingPause,
  RunningModel,
  RunningModelChanged,
  SessionContext,
  SessionName,
  SessionTokenUsage,
  SummaryReply,
  SwitchOutcome,
  TurnFailure,
  UserPrompt
} from "@/lib/types/agent";
import type { ModelChoice } from "@/lib/types/agent";
import { ChatStorage, RecordedConversation, RecordedConversationsChanged } from "@/lib/types/chat-storage";
import type { PacingControlPartKind, PacingRestUntil, PacingThrottle } from "@/lib/types/pacing";
import type { Scheme } from "@/lib/types/theme";
import { ShadowSummary } from "@/lib/usage/pacing/shadow-report/pacing-report";
import type { PacingReport } from "@/lib/usage/pacing/shadow-report/pacing-report";
import { z } from "@/lib/zod";

export const AGENT_COMMANDS = {
  AGENTS_DETECT: "agents_detect",
  AGENTS_REDETECT: "agents_redetect",
  AGENT_THEME_PUBLISH: "agent_theme_publish",
  AGENT_MODEL_OPTIONS: "agent_model_options",
  AGENT_APPLY_MODEL: "agent_apply_model",
  AGENT_BUDDY_SPEECH: "agent_buddy_speech",
  AGENT_SET_PACING_CONTROL: "agent_set_pacing_control",
  AGENT_PACING_SPAWN_REFUSED: "agent_pacing_spawn_refused",
  PACING_REPORT: "pacing_report",
  PACING_SHADOW_SUMMARY: "pacing_shadow_summary",
  CLAUDE_KEYBINDINGS: "claude_keybindings",
  CLAUDE_AUTO_COMPACT_WINDOW: "claude_auto_compact_window",
  AGENT_RESUME_ARGS: "agent_resume_args",
  AGENT_CONVERSATIONS: "agent_conversations",
  CHAT_STORAGE: "chat_storage",
  CHAT_STORAGE_DELETE: "chat_storage_delete",
  AGENT_SESSION_CONTEXT: "agent_session_context",
  AGENT_SESSION_GOAL: "agent_session_goal",
  SESSION_TOKEN_USAGE: "session_token_usage",
  AGENT_RUNNING_MODEL: "agent_running_model",
  AGENT_TURN_FAILURE: "agent_turn_failure",
  PROJECT_AUTONAME: "project_autoname",
  SESSION_GENERATE_NAME: "session_generate_name",
  SESSION_NAMING_PAUSE: "session_naming_pause",
  SESSION_SUMMARIZE: "session_summarize",
  SESSION_USER_PROMPTS: "session_user_prompts"
} as const;

export const AGENT_EVENTS = {
  AGENTS_DETECTED: "agents://detected",
  AGENT_MODEL_CHANGED: "agent-model://changed",
  AGENT_BUDDY_SPEECH_CHANGED: "agent-buddy://speech",
  AGENT_CONVERSATIONS_CHANGED: "agent-conversations://changed",
  MCP_CHANGED: "mcp://changed"
} as const;

export interface AgentCommandProtocol {
  /** The installed agents, from the backend's one cached detection. */
  [AGENT_COMMANDS.AGENTS_DETECT]: () => Agent[];
  /** Probe for installed agents now; a changed list is also broadcast as
   *  `agents://detected` to every window. */
  [AGENT_COMMANDS.AGENTS_REDETECT]: () => Agent[];
  /** Re-theme every RUNNING session of a live-themed agent (Claude Code) by
   *  rewriting the theme definition it watches. Sent on every scheme flip: the
   *  agent repaints itself, so a conversation in flight never restarts to
   *  follow the app's appearance (see theming.rs). */
  [AGENT_COMMANDS.AGENT_THEME_PUBLISH]: (data: { scheme: Scheme }) => void;
  /** The models `command` offers to switch to, from the agent's own local
   *  catalog. Empty for an agent PADE can't read a catalog for. */
  [AGENT_COMMANDS.AGENT_MODEL_OPTIONS]: (data: { command: string }) => ModelOption[];
  /** Apply a model / effort picked from the tab to the running session.
   *  `applied`: switched in place (Claude). `needsRestart`: the agent only
   *  takes a model at launch - relaunch it on its conversation. `nextLaunch`:
   *  it can't resume its conversation either, so the pick waits for its next
   *  launch. */
  [AGENT_COMMANDS.AGENT_APPLY_MODEL]: (data: {
    sessionId: string;
    command: string;
    conversationId: string;
    choice: ModelChoice;
  }) => SwitchOutcome;
  /** What the session's `/buddy` pet says now, null while it says nothing
   *  (as PADE's plugin in that Claude session wrote it). */
  [AGENT_COMMANDS.AGENT_BUDDY_SPEECH]: (data: { conversationId: string }) => string | null;
  /** Replace one part of a paced session's control, read by the agent's hook
   *  on every tool call: the model its subagents may spawn on (`cap`, null
   *  lifts it), whether it is being stopped (`stop`), when its rest ends
   *  (`rest`, epoch ms - its tool calls are held until then, null lifts it), or the account-wide
   *  round's per-subagent steps and spawn block (`throttle`). */
  [AGENT_COMMANDS.AGENT_SET_PACING_CONTROL]: (data: {
    command: string;
    conversationId: string;
    part:
      | {
          part: typeof PacingControlPartKind.enum.cap;
          value: {
            model: string;
            allowedModels: string[];
          } | null;
        }
      | {
          part: typeof PacingControlPartKind.enum.stop;
          value: boolean;
        }
      | {
          part: typeof PacingControlPartKind.enum.rest;
          value: PacingRestUntil;
        }
      | {
          part: typeof PacingControlPartKind.enum.throttle;
          value: PacingThrottle;
        };
  }) => void;
  /** When the session's hook last refused a subagent spawn (epoch ms), null
   *  when it never has. */
  [AGENT_COMMANDS.AGENT_PACING_SPAWN_REFUSED]: (data: { conversationId: string }) => number | null;
  /** This window's pacing scan, for the backend engine to compare its own
   *  decisions with (shadow phase: it acts on nothing). Wrapped in `report`,
   *  the name of the Rust command's one argument. */
  [AGENT_COMMANDS.PACING_REPORT]: (data: { report: PacingReport }) => void;
  /** How often the engine's decisions agreed with this app's, per kind, and the
   *  latest disagreements. */
  [AGENT_COMMANDS.PACING_SHADOW_SUMMARY]: () => ShadowSummary;
  /** The user's Claude Code keybindings as written, null when none. */
  [AGENT_COMMANDS.CLAUDE_KEYBINDINGS]: () => ClaudeKeybindings | null;
  /** Claude Code's auto-compaction window in tokens, null when it sets none. */
  [AGENT_COMMANDS.CLAUDE_AUTO_COMPACT_WINDOW]: () => number | null;
  /** Launch args that reopen the agent's recorded conversation for `cwd`
   *  (`["resume", "<uuid>"]` for Codex), empty when the agent has no such
   *  mechanism or no recording. `conversationId`: when the agent reported its
   *  own session id for it, that exact session is resumed. */
  [AGENT_COMMANDS.AGENT_RESUME_ARGS]: (data: { command: string; cwd: string; conversationId?: string }) => string[];
  /** Every conversation the agents recorded for `project`, newest first -
   *  the sidebar's take on each CLI's `/resume` list. */
  [AGENT_COMMANDS.AGENT_CONVERSATIONS]: (data: { project: string }) => RecordedConversation[];
  /** The disk every agent's chats take, and which chats these limits flag
   *  (a project's newest chat and last week's chats never are). */
  [AGENT_COMMANDS.CHAT_STORAGE]: (data: {
    sizeLimitMegabytes: number | null;
    storageLimitMegabytes: number | null;
  }) => ChatStorage;
  /** Delete the ticked chats (`ids`, only ones the saved limits flag), then
   *  measure again. */
  [AGENT_COMMANDS.CHAT_STORAGE_DELETE]: (data: { ids: string[] }) => ChatStorage;
  /** How full the session's context window is, read from the agent's own
   *  session log; `null` for an agent that keeps no readable log. */
  [AGENT_COMMANDS.AGENT_SESSION_CONTEXT]: (data: { command: string; conversationId?: string }) => SessionContext | null;
  /** The condition of the newest `/goal` the session set, read from its log;
   *  `null` when it set none or cleared it. */
  [AGENT_COMMANDS.AGENT_SESSION_GOAL]: (data: { command: string; conversationId?: string }) => string | null;
  /** What the session and each of its subagents spent since `since` (epoch
   *  ms), one entry per model, read from the agent's own transcripts; empty
   *  for an agent that keeps none. */
  [AGENT_COMMANDS.SESSION_TOKEN_USAGE]: (data: {
    command: string;
    conversationId?: string;
    since: number;
  }) => SessionTokenUsage;
  /** The model and effort the session runs, as the agent itself reported it
   *  (hooks, its session log, a plugin - never its terminal). `sessionId`
   *  lets an Antigravity session started without its own log be found by its
   *  process. */
  [AGENT_COMMANDS.AGENT_RUNNING_MODEL]: (data: {
    command: string;
    conversationId: string;
    sessionId?: string;
  }) => RunningModel | null;
  /** The API error the session's newest turn ended on, as the agent's own hook
   *  reported it (Claude's `StopFailure`), or null when it didn't. */
  [AGENT_COMMANDS.AGENT_TURN_FAILURE]: (data: { conversationId: string }) => TurnFailure | null;
  /** Suggest a name for a temp workspace via the agent CLI, else a heuristic. */
  [AGENT_COMMANDS.PROJECT_AUTONAME]: (data: { path: string }) => string | null;
  /** A concise session name from its transcript (null until there's enough
   *  conversation, or if nothing usable is produced). */
  [AGENT_COMMANDS.SESSION_GENERATE_NAME]: (data: { id: string }) => SessionName | null;
  /** The pause on naming while Copilot's free chats are used up, null when
   *  there is none. */
  [AGENT_COMMANDS.SESSION_NAMING_PAUSE]: () => NamingPause | null;
  /** A sentence or two on what the session has done and is doing now, from its
   *  transcript, for the agents dashboard. Spends nothing unless the dashboard
   *  is the window in front. */
  [AGENT_COMMANDS.SESSION_SUMMARIZE]: (data: {
    id: string;
    agent: string;
    /** The conversation the session is pinned to, whose own log may tie it
     *  to a pull request the summary then links. */
    conversationId: string | null;
  }) => SummaryReply;
  /** What the person asked the conversation lately, oldest first, from the
   *  agent's own log (null when there is none to read). */
  [AGENT_COMMANDS.SESSION_USER_PROMPTS]: (data: { command: string; conversationId: string }) => UserPrompt[] | null;
}

export const AGENT_RESPONSE_SCHEMAS = {
  [AGENT_COMMANDS.AGENTS_DETECT]: z.array(Agent),
  [AGENT_COMMANDS.AGENTS_REDETECT]: z.array(Agent),
  [AGENT_COMMANDS.AGENT_THEME_PUBLISH]: NO_REPLY,
  [AGENT_COMMANDS.AGENT_MODEL_OPTIONS]: z.array(ModelOption),
  [AGENT_COMMANDS.AGENT_APPLY_MODEL]: SwitchOutcome,
  [AGENT_COMMANDS.AGENT_BUDDY_SPEECH]: z.string().nullable(),
  [AGENT_COMMANDS.AGENT_SET_PACING_CONTROL]: NO_REPLY,
  [AGENT_COMMANDS.AGENT_PACING_SPAWN_REFUSED]: z.number().nullable(),
  [AGENT_COMMANDS.PACING_REPORT]: NO_REPLY,
  [AGENT_COMMANDS.PACING_SHADOW_SUMMARY]: ShadowSummary,
  [AGENT_COMMANDS.CLAUDE_KEYBINDINGS]: ClaudeKeybindings.nullable(),
  [AGENT_COMMANDS.CLAUDE_AUTO_COMPACT_WINDOW]: z.number().nullable(),
  [AGENT_COMMANDS.AGENT_RESUME_ARGS]: z.array(z.string()),
  [AGENT_COMMANDS.AGENT_CONVERSATIONS]: z.array(RecordedConversation),
  [AGENT_COMMANDS.CHAT_STORAGE]: ChatStorage,
  [AGENT_COMMANDS.CHAT_STORAGE_DELETE]: ChatStorage,
  [AGENT_COMMANDS.AGENT_SESSION_CONTEXT]: SessionContext.nullable(),
  [AGENT_COMMANDS.AGENT_SESSION_GOAL]: z.string().nullable(),
  [AGENT_COMMANDS.SESSION_TOKEN_USAGE]: SessionTokenUsage,
  [AGENT_COMMANDS.AGENT_RUNNING_MODEL]: RunningModel.nullable(),
  [AGENT_COMMANDS.AGENT_TURN_FAILURE]: TurnFailure.nullable(),
  [AGENT_COMMANDS.PROJECT_AUTONAME]: z.string().nullable(),
  [AGENT_COMMANDS.SESSION_GENERATE_NAME]: SessionName.nullable(),
  [AGENT_COMMANDS.SESSION_NAMING_PAUSE]: NamingPause.nullable(),
  [AGENT_COMMANDS.SESSION_SUMMARIZE]: SummaryReply,
  [AGENT_COMMANDS.SESSION_USER_PROMPTS]: z.array(UserPrompt).nullable()
} satisfies { [Key in keyof AgentCommandProtocol]: z.ZodType<ReturnType<AgentCommandProtocol[Key]>> };

export interface AgentEventProtocol {
  /** The installed agents changed (one was installed or removed). */
  [AGENT_EVENTS.AGENTS_DETECTED]: (data: Agent[]) => void;
  /** A session's model or effort may have changed: the agent reported
   *  (`sessionId` is its conversation id), or a settings file every session of
   *  an agent reads changed (`sessionId` null). */
  [AGENT_EVENTS.AGENT_MODEL_CHANGED]: (data: RunningModelChanged) => void;
  /** A session's `/buddy` pet started or stopped speaking. */
  [AGENT_EVENTS.AGENT_BUDDY_SPEECH_CHANGED]: (data: BuddySpeech) => void;
  /** An agent's recorded conversations may have changed (started, renamed,
   *  grown, replaced) - throttled per project in the backend. */
  [AGENT_EVENTS.AGENT_CONVERSATIONS_CHANGED]: (data: RecordedConversationsChanged) => void;
  /** Project MCP config changed in an agent's registered file. */
  [AGENT_EVENTS.MCP_CHANGED]: (data: McpChange) => void;
}

export const AGENT_PAYLOAD_SCHEMAS = {
  [AGENT_EVENTS.AGENTS_DETECTED]: z.array(Agent),
  [AGENT_EVENTS.AGENT_MODEL_CHANGED]: RunningModelChanged,
  [AGENT_EVENTS.AGENT_BUDDY_SPEECH_CHANGED]: BuddySpeech,
  [AGENT_EVENTS.AGENT_CONVERSATIONS_CHANGED]: RecordedConversationsChanged,
  [AGENT_EVENTS.MCP_CHANGED]: McpChange
} satisfies { [Key in keyof AgentEventProtocol]: z.ZodType<Parameters<AgentEventProtocol[Key]>[0]> };
