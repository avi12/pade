<!--
  Which part of the workspace the top bar is pointed at.

  A workspace is not always one thing: it can hold nested checkouts (a multi-repo
  folder, a submodule) and declared packages (a monorepo's members). The backend
  finds both (src-tauri/members.rs) and `stores/workspaceMembers` holds the list;
  this is the one control that lets you say which of them "here" means - the
  branch the pill beside it reports, and the directory a new agent tab or the
  editor opens in.

  It only appears when there IS something to switch between: a plain single-repo
  workspace keeps the top bar exactly as it was.
-->
<script lang="ts">
  import { uniqueBy } from "@/lib/util/data/unique";
  import Icon from "@/lib/Icon.svelte";
  import {
    activeMemberIn,
    branchOfMember,
    pathOfMember,
    selectMember,
    workspaceMembers
  } from "@/lib/stores/workspace/active-project/workspaceMembers.svelte";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import { hasSeveralMembers, memberLabel } from "@/lib/workspace/members/workspace-members";

  const { root }: {
    /** The open project - the root member's own directory. */
    root: string;
  } = $props();

  const MENU_ID = "member-menu";
  const MENU_ANCHOR = "--member-anchor";

  const members = $derived(workspaceMembers());
  const entries = $derived(
    members.map(member => {
      const path = pathOfMember(member);
      return {
        path,
        label: memberLabel({
          root,
          member
        }),
        branch: branchOfMember(path),
        icon: member.repository ? "branch" : "folder",
        isCurrent: path === activeMemberIn(root)
      } as const;
    })
  );
  const active = $derived(entries.find(entry => entry.isCurrent));
</script>

{#if hasSeveralMembers(members)}
  <span class="menu-host">
    <button
      style:anchor-name={MENU_ANCHOR}
      class="member-button menu-trigger"
      {@attach hint(() => "Part of the workspace new agents and the editor open in")}
      popovertarget={MENU_ID}
    >
      <Icon name={active?.icon ?? "folder"} size={13} />
      <span class="member-name">{active?.label ?? ""}</span>
      <span class="caret">▾</span>
    </button>
    <ul id={MENU_ID} style:position-anchor={MENU_ANCHOR} class="member-list popover-menu" popover>
      <li class="menu-separator">Open agents and editors in</li>
      {#each uniqueBy({ items: entries, key: entry => entry.path }) as entry (entry.path)}
        <li>
          <button
            class="menu-item member-row"
            class:current={entry.isCurrent}
            onclick={() => selectMember(entry.path)}
            popovertarget={MENU_ID}
            popovertargetaction="hide"
          >
            <span class="member">
              <Icon name={entry.icon} size={14} />{entry.label}
            </span>
            {#if entry.branch}
              <span class="member-branch">{entry.branch}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>
  </span>
{/if}

<style>
  /* Layout-neutral wrapper so the shared .menu-host rule can hold the trigger
     active while #member-menu is open. */
  .menu-host {
    display: contents;
  }

  /* Sits between the project pill and the branch pill, and reads as the quieter
     of the two: the project names the workspace, this names the part of it. */
  .member-button {
    display: inline-flex;
    flex-shrink: 0;
    gap: 6px;
    align-items: center;
    max-inline-size: 220px;
    padding: 6px 11px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--surface-2);
    color: var(--on-surface);
    font: inherit;
    font-weight: 600;
    font-size: 0.75rem;
    cursor: pointer;

    &:hover {
      background: var(--surface-3);
    }

    .member-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .caret {
      font-size: 0.625rem;
      opacity: 0.7;
    }
  }

  /* Shell and rows come from the shared .popover-menu and .menu-item; only
     width, anchor side and the row's quieter hover live here. */
  .member-list {
    min-inline-size: 240px;
    position-area: bottom span-right;

    .member-row {
      gap: 12px;
      justify-content: space-between;

      &:hover {
        background: var(--surface-2);
        color: var(--on-surface);
      }

      &.current {
        background: var(--primary-container);
        color: var(--on-primary-container);
      }
    }

    .member {
      display: inline-flex;
      gap: 8px;
      align-items: center;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* The branch reads as data, not prose - mono, like every other ref in the
       app, and quiet enough that the member's own name still leads. */
    .member-branch {
      flex-shrink: 0;
      color: var(--on-surface-variant);
      font-family: var(--font-monospace);
      font-size: 0.6875rem;
    }
  }
</style>
