<script lang="ts">
  import type { SidebarProject } from "@/lib/session/chats/sidebar-projects";
  import type { ChatPick, ConversationPick } from "@/lib/shell/sidebar/chats/chat-click";
  import { sidebarArrowKeys } from "@/lib/shell/sidebar/projects/sidebar-keyboard";
  import type { sidebarSections } from "@/lib/shell/sidebar/projects/sidebar-sections";
  import SidebarProjectGroup, { PIN_ID_ATTRIBUTE } from "@/lib/shell/sidebar/projects/SidebarProjectGroup.svelte";
  import type { WindowInfo } from "@/lib/types/window";
  import { isOpenInAnotherWindow } from "@/lib/workspace/open-windows";
  import ProjectSection from "@/lib/workspace/switcher/projects/ProjectSection.svelte";

  // The rail's scrolling project list: the Pinned and Recent sections (already
  // narrowed by the search), one group per project. Every action only reports
  // back - the rail owns the prompts and the settings requests.
  const {
    sections,
    isFiltered,
    labels,
    now,
    activeId,
    windowRows,
    onpick,
    onnewchat,
    onselectchat,
    onresumeconversation,
    ondeletechat,
    onstopchat,
    ontogglepin,
    onreorderpins,
    onrelabel,
    onrenamefolder,
    onremove,
    ondeleteproject
  }: {
    sections: ReturnType<typeof sidebarSections>;
    /** A search narrows the rows. */
    isFiltered: boolean;
    labels: Record<string, string>;
    now: number;
    activeId: string | null;
    /** The open windows - a project open in another one is marked, focused
     *  there when picked, and can't be renamed from here. */
    windowRows: WindowInfo[];
    onpick: (target: {
      project: string;
      event: MouseEvent;
    }) => void;
    onnewchat: (project: string) => void;
    onselectchat: (target: ChatPick) => void;
    onresumeconversation: (target: ConversationPick) => void;
    ondeletechat: (target: {
      project: string;
      chatId: string;
    }) => void;
    onstopchat: (target: {
      project: string;
      chatId: string;
    }) => void;
    ontogglepin: (target: {
      path: string;
      isPinned: boolean;
    }) => void;
    onreorderpins: (paths: string[]) => void;
    onrelabel: (project: string) => void;
    onrenamefolder: (project: string) => void;
    onremove: (project: string) => void;
    ondeleteproject: (project: string) => void;
  } = $props();

  const NO_MATCHES = "No projects match";
  const NO_PROJECTS = "No projects yet - open one to start a chat";

  // Pins reorder only when there's more than one and no search narrows the set -
  // the drag engine commits the visible rows, so a filtered subset would drop
  // the hidden pins from the saved order.
  const isPinListReorderable = $derived(!isFiltered && sections.pinned.length > 1);
  // The project last picked from this list. Opening it reorders the list in
  // more than one step (it turns recent, then current), so the scroll follows
  // it from the first step on rather than waiting for it to be current.
  let pickedProject = $state<string>();
  const followedProject = $derived(pickedProject ?? sections.recent.find(entry => entry.isCurrent)?.project);
  const isEmpty = $derived(sections.pinned.length === 0 && sections.recent.length === 0);
  // Without pins the list is one run of projects, so neither section needs a
  // label; with them, Pinned and Recent each wear theirs.
  const hasSectionHeads = $derived(sections.pinned.length > 0);
  const emptyMessage = $derived.by(() => {
    if (!isEmpty) {
      return null;
    }

    if (isFiltered) {
      return NO_MATCHES;
    }

    return NO_PROJECTS;
  });
</script>

{#snippet group(entry: SidebarProject, isPinned: boolean, isPinReorderable: boolean)}
  {@const isOpenElsewhere = isOpenInAnotherWindow({
    windowRows,
    path: entry.project
  })}
  <SidebarProjectGroup
    {activeId}
    group={entry}
    {isOpenElsewhere}
    {isPinReorderable}
    {isPinned}
    {labels}
    menu={{
      isRenamable: !isOpenElsewhere,
      ondelete: () => ondeleteproject(entry.project),
      onrelabel: () => onrelabel(entry.project),
      onremove: () => onremove(entry.project),
      onrenamefolder: () => onrenamefolder(entry.project),
      ontogglepin: () => ontogglepin({
        path: entry.project,
        isPinned: !isPinned
      })
    }}
    {now}
    ondeletechat={chatId => ondeletechat({
      project: entry.project,
      chatId
    })}
    onnewchat={() => {
      pickedProject = entry.project;
      onnewchat(entry.project);
    }}
    onpick={e => {
      pickedProject = entry.project;
      onpick({
        project: entry.project,
        event: e
      });
    }}
    {onreorderpins}
    onresumeconversation={picked => {
      pickedProject = entry.project;
      onresumeconversation({
        project: entry.project,
        ...picked
      });
    }}
    onselectchat={picked => {
      pickedProject = entry.project;
      onselectchat({
        project: entry.project,
        ...picked
      });
    }}
    onstopchat={chatId => onstopchat({
      project: entry.project,
      chatId
    })}
  />
{/snippet}

{#snippet pinnedGroup(entry: SidebarProject)}
  {@render group(entry, true, isPinListReorderable)}
{/snippet}

{#snippet recentGroup(entry: SidebarProject)}
  {@render group(entry, false, false)}
{/snippet}

<!-- Arrow keys move along and between the rail's keyboard lines (each
     `data-sidebar-line`, its controls marked `data-sidebar-item`); Tab stops
     on project headers only, which the markup's tabindex already arranges. -->
<div class="groups" class:sectioned={hasSectionHeads} {@attach sidebarArrowKeys}>
  <ProjectSection
    heading="Pinned"
    itemAttributes={entry => ({ [PIN_ID_ATTRIBUTE]: isPinListReorderable ? entry.project : undefined })}
    items={sections.pinned}
    key={entry => entry.project}
    row={pinnedGroup}
  />
  <ProjectSection
    followedKey={followedProject}
    heading={hasSectionHeads ? "Recent" : undefined}
    isReorderAnimated
    items={sections.recent}
    key={entry => entry.project}
    row={recentGroup}
  />

  {#if emptyMessage}
    <p class="empty">{emptyMessage}</p>
  {/if}
</div>

<style>
  /* The list scrolls on its own under the fixed head and search. Its rows
     shrink to the rail's width rather than overflow it, and the scrollbar is
     the skin's: thin, a primary-tinted thumb over the rail's own surface. */
  .groups {
    /* The sticky Pinned / Recent label's height - each project's header
       sticks right under it, so both read this one length. No labels, no
       offset. */
    --section-head-block-size: 0px;

    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 8px;
    overflow: hidden auto;
    min-block-size: 0;
    min-inline-size: 0;
    padding-block: 0 14px;
    padding-inline: 6px 4px;
    scrollbar-color: color-mix(in sRGB, var(--primary) 45%, transparent) var(--surface-1);
    scrollbar-width: thin;
    scrollbar-gutter: stable;

    &.sectioned {
      --section-head-block-size: 27px;
    }

    /* Cyberpunk: flat rows close-packed, each project's chats carrying the
       space under it. */
    :global(:root[data-palette="cyberpunk"]) & {
      gap: 0.125rem;
      padding-inline: 0.375rem;
    }
  }

  .empty {
    margin: 0;
    padding-block: 4px;
    padding-inline: 8px;
    color: var(--on-surface-variant);
    font-size: 0.75rem;
  }
</style>
