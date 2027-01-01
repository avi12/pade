<script lang="ts">
  import { uniqueBy } from "@/lib/util/data/unique";
  import { parseDiff } from "@/lib/code/diff";
  import DiffView from "@/lib/code/DiffView.svelte";
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import { effective } from "@/lib/settings/prefs.svelte";
  import { DiffStyle } from "@/lib/types/theme";
  import { VcsKind } from "@/lib/types/vcs";
  import type { StatusEntry } from "@/lib/types/vcs";
  import { latestOnly } from "@/lib/util/async/latest-only";
  import { formatCount } from "@/lib/util/format";
  import { baseName } from "@/lib/util/paths";

  // Working-tree changes: the unreviewed/staged groups and the inline diff of
  // the selected file. Agent-oriented review lives in the "unreviewed"
  // (unstaged) group; "approve" moves entries into the staged group.
  const { project, entries }: {
    project: string;
    entries: StatusEntry[];
  } = $props();

  // A selected file and its diff belong to one repository, so they are kept
  // with it and never show over another workspace's entries in this
  // long-lived lazy panel.
  let selection = $state<{
    project: string;
    entry: StatusEntry;
    diff: string;
  } | null>(null);
  const current = $derived.by(() => {
    const isSelectedHere = selection?.project === project;
    if (!isSelectedHere) {
      return null;
    }

    return selection;
  });
  const selected = $derived(current?.entry ?? null);
  const diff = $derived(current?.diff ?? "");
  // Fast clicks: only the newest asked-for file's diff lands.
  const settleLatestDiff = latestOnly();

  const unstaged = $derived(entries.filter(entry => !entry.staged));
  const staged = $derived(entries.filter(entry => entry.staged));

  async function readDiff({ workspace, entry }: { workspace: string; entry: StatusEntry }) {
    const isUntracked = entry.kind === VcsKind.enum.untracked;
    if (isUntracked) {
      return "(new file - not yet tracked)";
    }

    return await sendMessage(Command.VCS_DIFF, {
      cwd: workspace,
      path: entry.path,
      isStaged: entry.staged
    });
  }

  async function open(entry: StatusEntry) {
    const workspace = project;
    selection = {
      project: workspace,
      entry,
      diff: ""
    };
    const answer = await settleLatestDiff({
      promise: readDiff({
        workspace,
        entry
      }),
      isCurrent: () => workspace === project
    });
    if (answer.isFresh) {
      selection = {
        project: workspace,
        entry,
        diff: answer.value
      };
    }
  }

  // Diff rendering funnels through the shared parser and the shared DiffView
  // renderer (DRY) - one authoritative line classifier and one painter for the
  // Change Feed, this panel, and the commit modal.
  const diffLines = $derived(parseDiff(diff));
  const isSplit = $derived(effective.diffStyle === DiffStyle.enum.split);
</script>

{#snippet group({ label, dotClass, group }: { label: string; dotClass: string; group: StatusEntry[] })}
  {#if group.length}
    <section class="group">
      <h3><span class="dot {dotClass}"></span> {label} <span class="n">{formatCount(group.length)}</span></h3>
      {#each uniqueBy({ items: group, key: entry => entry.path }) as entry (entry.path)}
        <button class="row" class:selected={selected?.path === entry.path} onclick={() => open(entry)}>
          <span class="k {entry.kind}">{entry.kind[0].toUpperCase()}</span>
          <span class="fname">{baseName(entry.path)}</span>
        </button>
      {/each}
    </section>
  {/if}
{/snippet}

{@render group({ label: "Unreviewed", dotClass: "agent", group: unstaged })}
{@render group({ label: "Staged", dotClass: "staged", group: staged })}

{#if !entries.length}
  <p class="empty">Working tree clean</p>
{/if}

{#if selected}
  <section class="diff">
    <h3 class="difftitle">{baseName(selected.path)}</h3>
    <div class="diffbody" data-snippet-path={selected.path}>
      <DiffView {diffLines} split={isSplit} />
    </div>
  </section>
{/if}

<style>
  .n {
    padding-block: 1px;
    padding-inline: 7px;
    border-radius: var(--radius-full);
    background: var(--surface-2);
    color: var(--on-surface);
    font-weight: 700;
    font-size: 0.6875rem;
  }

  .dot {
    block-size: 8px;
    inline-size: 8px;
    border-radius: var(--radius-full);
  }

  .dot.agent {
    background: var(--tertiary);
  }

  .dot.staged {
    background: var(--primary);
  }

  .row {
    display: flex;
    gap: 10px;
    align-items: center;
    inline-size: 100%;
    padding-block: 7px;
    padding-inline: 9px;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--on-surface);
    text-align: start;
    cursor: pointer;
  }

  .row:hover {
    background: var(--surface-2);
  }

  .row.selected {
    background: var(--primary-container);
    color: var(--on-primary-container);
  }

  .k {
    display: grid;
    flex: none;
    place-items: center;
    block-size: 18px;
    inline-size: 18px;
    border-radius: var(--radius-small);
    color: #ffffff;
    font-weight: 700;
    font-size: 0.6875rem;
  }

  .k.created,
  .k.untracked {
    background: var(--tertiary);
  }

  .k.modified,
  .k.renamed {
    background: var(--primary);
  }

  .k.deleted {
    background: var(--critical);
  }

  .fname {
    overflow: hidden;
    font-family: var(--font-monospace);
    font-size: 0.75rem;
    text-overflow: ellipsis;
    white-space: nowrap;

    :global(:root[data-palette="cyberpunk"]) & {
      letter-spacing: 0.02em;
    }
  }

  /* `flex: none` matters: the panel's `.scroll` column would otherwise shrink
     this section (overflow: hidden zeroes its automatic minimum size) to a
     2px sliver whenever the file list + commits fill the viewport. */
  .diff {
    flex: none;
    overflow: hidden;
    border: 1px solid var(--outline);
    border-radius: var(--radius-medium);
  }

  .difftitle {
    margin: 0;
    padding: 8px 12px;
    background: var(--surface-2);
    color: var(--on-surface);
    font-family: var(--font-monospace);
    font-weight: 600;
    font-size: 0.75rem;
    letter-spacing: 0;
    text-transform: none;
  }

  /* Scroll container around the shared DiffView. */
  .diffbody {
    overflow: auto;
    max-block-size: 300px;
    padding-block: 8px;
    background: var(--code-background);
  }
</style>
