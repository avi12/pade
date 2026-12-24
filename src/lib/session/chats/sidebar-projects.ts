// The sidebar's view model of a window's chats: every project in the sidebar
// with its rows - the sessions live here, those another window runs, the
// stored chats of the persisted registry (`chat-registry`) and the recorded
// conversations no chat holds yet - in the order the sidebar lists them.

import type { ElsewhereSession } from "@/lib/dashboard/board/board-protocol";
import { chatsForProject, persistedChatsFromSessions } from "@/lib/session/chats/chat-registry";
import type { PersistedChat, StoredChatRegistry } from "@/lib/session/chats/chat-registry";
import { isSameProject, sessionsOfProject } from "@/lib/session/chats/session-projects";
import type { AgentSession, SessionStatus } from "@/lib/types/agent";
import type { RecordedConversation } from "@/lib/types/chat-storage";
import { normalizePath } from "@/lib/util/paths";

/** One chat row in the sidebar. A live row runs in this window, or - with
 *  `windowLabel` - in another PADE window, whose last reported `status` it
 *  shows. A recorded conversation no chat holds yet carries `resume` -
 *  picking it reopens that conversation. */
export interface SidebarChat {
  id: string;
  project: string;
  label: string;
  agentId: string;
  isLive: boolean;
  windowLabel?: string;
  status?: SessionStatus;
  resume?: RecordedConversation;
}

/** One project and its chats in the sidebar. */
export interface SidebarProject {
  project: string;
  isCurrent: boolean;
  chats: SidebarChat[];
}

/** A recorded conversation's row when the agent never titled it. */
const UNTITLED_CONVERSATION_LABEL = "Untitled conversation";

/** A session another window runs, as the sidebar needs it. */
type ElsewhereRow = Pick<
  ElsewhereSession,
  "id" | "project" | "name" | "agentId" | "conversationId" | "status" | "windowLabel"
>;

/** The project's recorded conversations that no row above already holds, as
 *  resumable rows. */
function recordedChats({
  project,
  heldConversations,
  recorded
}: {
  project: string;
  heldConversations: ReadonlySet<string | undefined>;
  recorded: readonly RecordedConversation[];
}) {
  const chats: SidebarChat[] = recorded
    .filter(conversation => !heldConversations.has(conversation.conversationId))
    .map(conversation => ({
      id: `${conversation.agentId}:${conversation.conversationId}`,
      project,
      label: conversation.title ?? UNTITLED_CONVERSATION_LABEL,
      agentId: conversation.agentId,
      isLive: false,
      resume: conversation
    }));
  return chats;
}

function chatRow({ chat, isLive }: { chat: PersistedChat; isLive: boolean }) {
  const row: SidebarChat = {
    id: chat.id,
    project: chat.project,
    label: chat.label ?? chat.agent.label,
    agentId: chat.agent.id,
    isLive
  };
  return row;
}

function elsewhereRow(session: ElsewhereRow) {
  const row: SidebarChat = {
    id: session.id,
    project: session.project,
    label: session.name,
    agentId: session.agentId,
    isLive: true,
    windowLabel: session.windowLabel,
    status: session.status
  };
  return row;
}

/** One project's rows: its live sessions here, then the ones other windows
 *  run, then its persisted chats nothing runs, then the recorded
 *  conversations none of those holds - so a running session never also shows
 *  as something to resume. */
function projectChats({
  project,
  registry,
  liveSessions,
  liveLabels,
  elsewhereSessions,
  recorded
}: {
  project: string;
  registry: StoredChatRegistry;
  liveSessions: readonly AgentSession[];
  liveLabels: Readonly<Record<string, string | undefined>>;
  elsewhereSessions: readonly ElsewhereRow[];
  recorded: readonly RecordedConversation[];
}) {
  const live = persistedChatsFromSessions({
    sessions: sessionsOfProject({
      sessions: liveSessions,
      project
    }),
    labels: liveLabels,
    now: 0
  });
  const liveIds = new Set(live.map(chat => chat.id));
  const elsewhere = sessionsOfProject({
    sessions: elsewhereSessions,
    project
  }).filter(session => !liveIds.has(session.id));
  const runningIds = new Set([...liveIds, ...elsewhere.map(session => session.id)]);
  const runningConversations = new Set([
    ...live.map(chat => chat.conversationId),
    ...elsewhere.map(session => session.conversationId)
  ]);
  const stored = chatsForProject({
    registry,
    project
  }).filter(chat => !runningIds.has(chat.id) && !runningConversations.has(chat.conversationId));
  return [
    ...live.map(chat =>
      chatRow({
        chat,
        isLive: true
      })
    ),
    ...elsewhere.map(elsewhereRow),
    ...stored.map(chat =>
      chatRow({
        chat,
        isLive: false
      })
    ),
    ...recordedChats({
      project,
      heldConversations: new Set([...runningConversations, ...stored.map(chat => chat.conversationId)]),
      recorded
    })
  ];
}

/** Build the sidebar's groups: the ordered projects, each with its chats.
 *  Every project's live sessions are live rows - this window's (their labels
 *  and order are the truth on screen) and the ones other PADE windows report
 *  - and below them its persisted chats and the conversations the agents
 *  recorded for it (their `/resume` lists). The project in front is the
 *  current one. A project with no chats still gets a group, so it can be
 *  switched to and started from. */
export function sidebarProjects({
  registry,
  projectOrder,
  activeProject,
  liveSessions,
  liveLabels,
  elsewhereSessions,
  recordedConversations
}: {
  registry: StoredChatRegistry;
  projectOrder: readonly string[];
  activeProject: string;
  liveSessions: readonly AgentSession[];
  liveLabels: Readonly<Record<string, string | undefined>>;
  elsewhereSessions: readonly ElsewhereRow[];
  recordedConversations: (project: string) => readonly RecordedConversation[];
}) {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const project of projectOrder) {
    const isBlankOrKnownProject = project === "" || seen.has(normalizePath(project));
    if (isBlankOrKnownProject) {
      continue;
    }

    seen.add(normalizePath(project));
    ordered.push(project);
  }

  return ordered.map(project => ({
    project,
    isCurrent:
      activeProject !== "" &&
      isSameProject({
        left: project,
        right: activeProject
      }),
    chats: projectChats({
      project,
      registry,
      liveSessions,
      liveLabels,
      elsewhereSessions,
      recorded: recordedConversations(project)
    })
  }));
}
