// The persisted chat registry: every project's chats, kept in localStorage
// so the left sidebar can list them, switch between them and bring them back
// after a relaunch. A chat is a session that has been closed with the app -
// its process is gone, but its agent, conversation id and label remain, so
// reopening it resumes that conversation (Claude through its pinned
// `--session-id`, the others through `agent_resume_args`).

import { isSameProject } from "@/lib/session/chats/session-projects";
import { Agent, EDITOR_AGENT_ID_PREFIX, ModelChoice } from "@/lib/types/agent";
import type { AgentSession } from "@/lib/types/agent";
import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

const CHAT_REGISTRY_STORAGE_KEY = "pade.project-chats";

/** Terminal-editor sessions carry this agent id prefix - they are editors
 *  opened in a pane, not chats, so they never enter the registry. */

/** One chat as it survives a relaunch: enough to relaunch the same agent on
 *  the same conversation in the same folder. */
const PersistedChat = z.object({
  id: NonEmptyText,
  project: NonEmptyText,
  agent: Agent,
  label: z.string().optional(),
  cwd: z.string().optional(),
  branch: z.string().optional(),
  conversationId: z.string().optional(),
  modelChoice: ModelChoice.optional(),
  updatedAt: z.number()
});
export type PersistedChat = z.infer<typeof PersistedChat>;

/** The whole registry: every persisted chat, which chat each project last had
 *  in front, and the project the user last worked in. */
const StoredChatRegistry = z.object({
  chats: z.array(PersistedChat).default([]),
  activeChatByProject: z.record(z.string(), z.string()).default({}),
  lastProject: z.string().default("")
});
export type StoredChatRegistry = z.infer<typeof StoredChatRegistry>;

function emptyChatRegistry() {
  return {
    chats: [],
    activeChatByProject: {},
    lastProject: ""
  };
}

export function loadChatRegistry() {
  return (
    readStoredJson({
      key: CHAT_REGISTRY_STORAGE_KEY,
      schema: StoredChatRegistry
    }) ?? emptyChatRegistry()
  );
}

/** Whether a `storage` event - another window of this PADE instance saving -
 *  touched the registry (a `null` key is the whole storage being cleared). */
export function isChatRegistryKey(key: string | null) {
  return key === null || key === CHAT_REGISTRY_STORAGE_KEY;
}

export function saveChatRegistry(registry: StoredChatRegistry) {
  writeStoredJson({
    key: CHAT_REGISTRY_STORAGE_KEY,
    value: registry
  });
}

/** The window's live sessions as persisted chats, each under the project it
 *  belongs to. Editor panes are skipped - they are not conversations. */
export function persistedChatsFromSessions({
  sessions,
  labels,
  now
}: {
  sessions: readonly AgentSession[];
  labels: Readonly<Record<string, string | undefined>>;
  now: number;
}) {
  const chats: PersistedChat[] = [];
  for (const session of sessions) {
    if (session.agent.id.startsWith(EDITOR_AGENT_ID_PREFIX)) {
      continue;
    }

    chats.push({
      id: session.id,
      project: session.project,
      agent: session.agent,
      label: labels[session.id],
      cwd: session.cwd,
      branch: session.branch,
      conversationId: session.conversationId,
      modelChoice: session.modelChoice,
      updatedAt: now
    });
  }

  return chats;
}

/** Store the window's live chats, each under its own project: a live chat
 *  replaces its stored copy, every other stored chat stays (a chat closed for
 *  good is forgotten through `registryWithoutChat`, never by being absent - a
 *  window leaving a project passes through empty, and a chat relaunched from
 *  the rail must not erase its project's other chats). The project in front
 *  records its active chat and becomes the last project. No live chats leaves
 *  the registry as it is. */
export function registryWithLiveChats({
  registry,
  chats,
  activeChatId,
  activeProject
}: {
  registry: StoredChatRegistry;
  chats: readonly PersistedChat[];
  activeChatId: string | null;
  activeProject: string;
}) {
  if (chats.length === 0) {
    return registry;
  }

  const liveIds = new Set(chats.map(chat => chat.id));
  const isActiveChatLive = activeChatId !== null && liveIds.has(activeChatId);
  return {
    chats: [...registry.chats.filter(chat => !liveIds.has(chat.id)), ...chats],
    activeChatByProject: isActiveChatLive
      ? {
          ...registry.activeChatByProject,
          [activeProject]: activeChatId
        }
      : registry.activeChatByProject,
    lastProject: activeProject === "" ? registry.lastProject : activeProject
  };
}

/** Forget one chat. When it was its project's active chat, that pointer goes
 *  with it so a later restore never looks for a chat that is not there. */
export function registryWithoutChat({
  registry,
  project,
  chatId
}: {
  registry: StoredChatRegistry;
  project: string;
  chatId: string;
}) {
  const activeChatByProject = { ...registry.activeChatByProject };
  if (activeChatByProject[project] === chatId) {
    delete activeChatByProject[project];
  }

  return {
    ...registry,
    chats: registry.chats.filter(
      chat =>
        !(
          chat.id === chatId &&
          isSameProject({
            left: chat.project,
            right: project
          })
        )
    ),
    activeChatByProject
  };
}

/** One project's persisted chats, in the order they were last saved. */
export function chatsForProject({ registry, project }: { registry: StoredChatRegistry; project: string }) {
  return registry.chats.filter(chat =>
    isSameProject({
      left: chat.project,
      right: project
    })
  );
}

/** One persisted chat by id, when its project still has it. */
export function persistedChat({
  registry,
  project,
  chatId
}: {
  registry: StoredChatRegistry;
  project: string;
  chatId: string;
}) {
  return chatsForProject({
    registry,
    project
  }).find(chat => chat.id === chatId);
}
