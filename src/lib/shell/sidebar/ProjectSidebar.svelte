<script lang="ts">
  import type { ElsewhereSession } from "@/lib/dashboard/board/board-protocol";
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import type { StoredChatRegistry } from "@/lib/session/chats/chat-registry";
  import { sidebarProjects } from "@/lib/session/chats/sidebar-projects";
  import { sendSettingsMessage } from "@/lib/settings/settings-requests";
  import { settings } from "@/lib/settings/settings.svelte";
  import { PROJECT_SEARCH_ID } from "@/lib/shell/shortcuts/window-shortcut-actions";
  import { activityCounts, liveChatActivity } from "@/lib/shell/sidebar/chats/chat-activity";
  import type { ChatPick, ConversationPick } from "@/lib/shell/sidebar/chats/chat-click";
  import {
    firstListedProject,
    sidebarProjectOrder,
    sidebarSections
  } from "@/lib/shell/sidebar/projects/sidebar-sections";
  import SidebarProjectList from "@/lib/shell/sidebar/projects/SidebarProjectList.svelte";
  import SidebarHeader from "@/lib/shell/sidebar/SidebarHeader.svelte";
  import { recordedConversations, refreshRecordedConversations } from "@/lib/stores/session/recordedConversations.svelte";
  import { sessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
  import { invalidateProjectBranches } from "@/lib/stores/workspace/project-rows/projectBranches.svelte";
  import { revalidateProjectIcons } from "@/lib/stores/workspace/project-rows/projectIcons.svelte";
  import { revalidateProjectKinds } from "@/lib/stores/workspace/project-rows/projectKinds.svelte";
  import { revalidateProjectLanguages } from "@/lib/stores/workspace/project-rows/projectLanguages.svelte";
  import type { AgentSession } from "@/lib/types/agent";
  import { WindowMode } from "@/lib/types/window";
  import type { WindowInfo } from "@/lib/types/window";
  import { isNewWindowClick, otherWindowWith } from "@/lib/workspace/open-windows";
  import type { Relocator } from "@/lib/workspace/relocate/workspace-relocate";
  import SwitcherDialogs from "@/lib/workspace/switcher/dialogs/SwitcherDialogs.svelte";
  import FolderWatch from "@/lib/workspace/switcher/FolderWatch.svelte";
  import SwitcherFilter from "@/lib/workspace/switcher/SwitcherFilter.svelte";
  import type { UnlistenFn } from "@tauri-apps/api/event";
  import { onDestroy, onMount } from "svelte";

  // The left rail - the one place for projects. A search on top (Ctrl P), then
  // every project as the switcher's rich row (pins first, then the project in
  // front, the recents and any other holding chats) with its chats grouped
  // under it - its live sessions, in this window or another, then the
  // persisted and recorded ones, reopened on their own conversations when
  // picked. The project actions (picker, rename, new windows) hang off the
  // head.
  const {
    registry,
    project,
    sessions,
    elsewhereSessions,
    activeId,
    onopenproject,
    onopenthrowaway,
    onswitch,
    ondeleteproject,
    onrenamefolder,
    onselectchat,
    onresumeconversation,
    ondeletechat,
    onstopchat,
    onnewchat
  }: {
    registry: StoredChatRegistry;
    /** The project in front - the active session's. Empty while the picker
     *  is up. */
    project: string;
    /** Every session this window holds, whatever its project. */
    sessions: AgentSession[];
    /** The sessions the other PADE windows run. */
    elsewhereSessions: readonly ElsewhereSession[];
    activeId: string | null;
    /** Start a new session in `project`, beside the ones already open. */
    onopenproject: (project: string) => void;
    /** Start a throwaway workspace in this window, beside what runs here. */
    onopenthrowaway: () => void;
    /** Open the full picker - absent where the picker is already on screen. */
    onswitch?: () => void;
    /** Delete a project's directory from disk - resolves once removed (or
     *  throws its message for the still-open prompt). */
    ondeleteproject: (project: string) => Promise<void>;
    /** Rename a project's folder on disk where it stands. */
    onrenamefolder: Relocator["renameFolder"];
    onselectchat: (target: ChatPick) => void;
    onresumeconversation: (target: ConversationPick) => void;
    ondeletechat: (target: {
      project: string;
      chatId: string;
    }) => void;
    /** End a live chat's agent session the way closing its tab does. */
    onstopchat: (target: {
      project: string;
      chatId: string;
    }) => void;
    onnewchat: (project: string) => void;
  } = $props();

  let filter = $state("");
  // The other PADE windows - a project one of them has open is focused there
  // rather than opened twice, and can't have its folder renamed from here.
  let windowRows = $state<WindowInfo[]>([]);
  // The instant every row's "last accessed" age is measured against - renewed
  // whenever the rail is looked at again, so the ages stay a glance, not a clock.
  let now = $state(Date.now());

  // The row prompts (delete directory, relabel, rename folder): a target opens
  // its prompt; the parent only performs the removal or the move.
  let deleteTarget = $state<string | null>(null);
  let relabelTarget = $state<string | null>(null);
  let renameFolderTarget = $state<string | null>(null);

  const projectOrder = $derived(
    sidebarProjectOrder({
      current: project,
      pinned: settings.pinnedProjects,
      recent: settings.recentProjects
    })
  );

  const liveLabels = $derived(
    Object.fromEntries(sessions.map(session => [session.id, sessionLabel(session.id)] as const))
  );

  const groups = $derived(
    sidebarProjects({
      registry,
      projectOrder,
      activeProject: project,
      liveSessions: sessions,
      liveLabels,
      elsewhereSessions,
      recordedConversations
    })
  );

  // How many chats across every listed project are working and wait on you -
  // the head's totals, whatever the search narrows.
  const counts = $derived(
    activityCounts(
      groups.flatMap(group => group.chats.map(chat => liveChatActivity(chat)))
    )
  );

  // The rail folded to a strip - kept for this window's life, not saved.
  let isCollapsed = $state(false);

  const sections = $derived(
    sidebarSections({
      groups,
      pinned: settings.pinnedProjects,
      query: filter,
      labels: settings.labels
    })
  );

  // Hand the store the listed projects to read (it re-reads them itself when
  // an agent's store changes), again whenever they change or a live chat -
  // here or in another window - is swapped for another: a closed or
  // handed-off chat lives on as a recorded conversation, at the same chat
  // count. One joined key of both, so a registry save that leaves them as
  // they were doesn't re-read anything.
  const liveConversationKey = $derived(
    [...sessions, ...elsewhereSessions].map(session => session.conversationId ?? session.id).join(" ")
  );
  const refreshKey = $derived([liveConversationKey, ...projectOrder].join("\n"));
  $effect(() => {
    const [, ...projects] = refreshKey.split("\n");
    refreshRecordedConversations(projects);
  });

  async function loadOpenWindows() {
    try {
      windowRows = await sendMessage(Command.WINDOW_LIST);
    } catch (error) {
      console.warn("pade: keeping the last-known open windows", error);
    }
  }

  /** Bring a project up: one another window has in front is focused there,
   *  Ctrl/Cmd/Shift opens a new window, and anything else starts a new session
   *  in it here, beside the ones already open - even in the project in front,
   *  the same as its new-chat button. */
  async function pickProject({ project: picked, shouldOpenNewWindow }: {
    project: string;
    shouldOpenNewWindow: boolean;
  }) {
    // The search found what it was for; the full rail comes back (as it does
    // after picking a chat or starting a new one below).
    filter = "";
    const openWindow = otherWindowWith({
      windowRows,
      path: picked
    });
    if (openWindow) {
      await sendMessage(Command.WINDOW_FOCUS_LABEL, { label: openWindow.label });
      return;
    }

    if (shouldOpenNewWindow) {
      await sendMessage(Command.WINDOW_CREATE, {
        mode: WindowMode.enum.open,
        path: picked
      });
      return;
    }

    onopenproject(picked);
  }

  onMount(loadOpenWindows);

  // Keep the branch chips honest: a branch switch or git init in any listed
  // project re-asks for the visible rows.
  let unlistenGitState: UnlistenFn | undefined;
  onMount(async () => {
    unlistenGitState = await onMessage(EventType.GIT_STATE, invalidateProjectBranches).ready();
  });
  onDestroy(() => unlistenGitState?.());

  // A window opened, closed or moved to another project elsewhere - the
  // "open in another window" marks follow.
  let unlistenWindowsChanged: UnlistenFn | undefined;
  onMount(async () => {
    unlistenWindowsChanged = await onMessage(EventType.WINDOWS_CHANGED, loadOpenWindows).ready();
  });
  onDestroy(() => unlistenWindowsChanged?.());
</script>

<svelte:document
  onvisibilitychange={async () => {
    if (document.hidden) {
      return;
    }

    // Looked at again: fresh ages, branches, kinds, icons and open windows.
    now = Date.now();
    invalidateProjectBranches();
    revalidateProjectKinds();
    revalidateProjectIcons();
    revalidateProjectLanguages();
    await loadOpenWindows();
  }}
/>

<nav class="sidebar" class:collapsed={isCollapsed} aria-label="Projects and chats">
  <SidebarHeader
    {isCollapsed}
    needsYouCount={counts.needsYou}
    {onopenthrowaway}
    {onswitch}
    ontogglecollapse={() => {
      isCollapsed = !isCollapsed;
    }}
    pausedCount={counts.paused}
    workingCount={counts.working}
  />

  <search class="search" hidden={isCollapsed}>
    <!-- Ctrl P focuses it from anywhere (a window shortcut) -->
    <SwitcherFilter
      id={PROJECT_SEARCH_ID}
      onenter={async () => {
        const first = firstListedProject(sections);
        if (first !== undefined) {
          await pickProject({
            project: first,
            shouldOpenNewWindow: false
          });
        }
      }}
      bind:value={filter}
    />
  </search>

  {#if !isCollapsed}
    <SidebarProjectList
      {activeId}
      isFiltered={filter.trim() !== ""}
      labels={settings.labels}
      {now}
      {ondeletechat}
      ondeleteproject={target => {
        deleteTarget = target;
      }}
      onnewchat={target => {
        filter = "";
        onnewchat(target);
      }}
      onpick={async ({ project: picked, event }) => await pickProject({
        project: picked,
        shouldOpenNewWindow: isNewWindowClick(event)
      })}
      onrelabel={target => {
        relabelTarget = target;
      }}
      onremove={async target => {
        await sendSettingsMessage(Command.WORKSPACE_REMOVE_RECENT, { path: target });
      }}
      onrenamefolder={target => {
        renameFolderTarget = target;
      }}
      onreorderpins={async paths => {
        await sendSettingsMessage(Command.WORKSPACE_SET_PINNED_ORDER, { paths });
      }}
      onresumeconversation={target => {
        filter = "";
        onresumeconversation(target);
      }}
      onselectchat={target => {
        filter = "";
        onselectchat(target);
      }}
      {onstopchat}
      ontogglepin={async target => {
        await sendSettingsMessage(Command.WORKSPACE_SET_PINNED, target);
      }}
      {sections}
      {windowRows}
    />
  {/if}

  <SwitcherDialogs
    labels={settings.labels}
    ondelete={ondeleteproject}
    {onrenamefolder}
    bind:deleteTarget
    bind:relabelTarget
    bind:renameFolderTarget
  />

  <!-- A listed folder deleted or renamed outside PADE leaves the rail -->
  <FolderWatch
    isActive
    onvanish={async () => {
      await sendSettingsMessage(Command.WORKSPACE_PRUNE);
    }}
    projects={[...settings.pinnedProjects, ...settings.recentProjects]}
  />
</nav>

<style>
  /* The left rail - a fixed-width column that never squeezes the terminal:
     the head and search stay put while the project list scrolls on its own. */
  .sidebar {
    display: flex;
    flex: none;
    flex-direction: column;
    min-block-size: 0;
    inline-size: 272px;
    border-inline-end: 1px solid var(--outline);
    background: var(--surface-1);

    @media (prefers-reduced-motion: no-preference) {
      :global(:root[data-palette="cyberpunk"]) & {
        animation: var(--cyber-glitch-in-animation);
      }
    }

    /* Folded, the rail is a strip holding only the button that opens it. */
    &.collapsed {
      inline-size: 2.75rem;
    }

    /* Cyberpunk frames the rail with a two-pixel rule on its inner edge. */
    :global(:root[data-palette="cyberpunk"]) & {
      border-inline-end: 2px solid var(--cyber-frame);
    }

    /* Starting from the picker, the project rail is the same on both screens,
       so it holds still while the rest cross-fades into the workspace. Named
       only for the transition (App's showWorkspace sets the class): a standing
       name would make the rail the containing block of every fixed tooltip
       inside it. */
    :global(:root.entering-workspace) & {
      view-transition-name: project-sidebar;
    }
  }

  :global(::view-transition-group(project-sidebar)) {
    animation-duration: 260ms;
    animation-timing-function: var(--ease);
  }

  .search {
    flex: none;
    padding-block-end: 4px;
    padding-inline: 6px;
  }

  @media (width <= 720px) {
    .sidebar:not(.collapsed) {
      inline-size: 208px;
    }
  }
</style>
