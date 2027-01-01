// The window's live sync onto the persisted chat registry: the rail's memory
// kept in step with the running sessions.

import { untrack } from "svelte";

import {
  loadChatRegistry,
  persistedChatsFromSessions,
  registryWithLiveChats,
  registryWithoutChat,
  saveChatRegistry
} from "@/lib/session/chats/chat-registry";
import type { StoredChatRegistry } from "@/lib/session/chats/chat-registry";
import type { WindowSessions } from "@/lib/shell/sessions/windowSessions.svelte";
import { sessionLabel } from "@/lib/stores/session/sessionLabels.svelte";

/** Every project's persisted chats (lib/session/chats/chat-registry) - the left
 *  rail's memory, loaded once and kept in sync with the live sessions. */
export function createLiveChatSync() {
  // The registry as last set by an explicit event: loaded, adopted from
  // another window's save, or a chat forgotten. The live sessions fold into it.
  let base = $state.raw<StoredChatRegistry>(loadChatRegistry());
  let source = $state.raw<LiveSource | undefined>();

  // The fold carries over between runs, so a chat that left the live set
  // (handed to another window) stays listed until it is forgotten; a new
  // base restarts the fold from it.
  let foldedFrom = base;
  let folded = base;
  const registry = $derived.by(() => {
    const live = liveChatsOf(source);
    const isNewBase = base !== foldedFrom;
    const start = isNewBase ? base : folded;
    foldedFrom = base;
    folded =
      live === undefined
        ? start
        : registryWithLiveChats({
            registry: start,
            ...live
          });
    return folded;
  });

  function forgetChat({ project, chatId }: { project: string; chatId: string }) {
    base = registryWithoutChat({
      registry,
      project,
      chatId
    });
    saveChatRegistry(registry);
  }

  // Keep the persisted chat registry in step with this window's live
  // sessions, each under its own project, labels included, so a relaunch can
  // list and resume them. A chat closed for good leaves through `forgetChat`,
  // never by being absent here. The effect only persists what the registry
  // already derives.
  function followSessions(live: LiveSource) {
    source = live;
    let saved = untrack(() => registry);
    $effect(() => {
      const next = registry;
      if (next === saved) {
        return;
      }

      saved = next;
      saveChatRegistry(next);
    });
  }

  return {
    get registry() {
      return registry;
    },
    forgetChat,
    followSessions,
    adoptStoredCopy() {
      base = loadChatRegistry();
    }
  };
}

/** Where the live chats come from: this window's sessions and its front project. */
interface LiveSource {
  windowSessions: Pick<WindowSessions, "activeId" | "sessions">;
  activeProject: () => string;
}

/** The live sessions as chats to fold in, or none while no session runs. */
function liveChatsOf(source: LiveSource | undefined) {
  if (source === undefined || source.windowSessions.sessions.length === 0) {
    return undefined;
  }

  const { windowSessions, activeProject } = source;
  return {
    chats: persistedChatsFromSessions({
      sessions: windowSessions.sessions,
      labels: Object.fromEntries(
        windowSessions.sessions.map(session => [session.id, sessionLabel(session.id)] as const)
      ),
      now: Date.now()
    }),
    activeChatId: windowSessions.activeId,
    activeProject: activeProject()
  };
}

export type LiveChatSync = ReturnType<typeof createLiveChatSync>;
