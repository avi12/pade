<script lang="ts">
  import { unique } from "@/lib/util/data/unique";
  import Icon from "@/lib/Icon.svelte";
  import type { Ide } from "@/lib/types/editor";
  import { collapseRow } from "@/lib/ui/motion";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import { truncationTooltip } from "@/lib/ui/tooltip/truncation-tooltip";
  import { displayName, isTemporaryWorkspace } from "@/lib/util/paths";
  import LanguageBar from "@/lib/workspace/display/LanguageBar.svelte";
  import LastAccessed from "@/lib/workspace/display/LastAccessed.svelte";
  import TempBadge from "@/lib/workspace/display/TempBadge.svelte";
  import type { WorkspaceLifecycle } from "@/panels/picker/workspace-rows/lifecycle.svelte";
  import OpenInEditorButton from "@/panels/picker/workspace-rows/OpenInEditorButton.svelte";
  import RowMenu from "@/panels/picker/workspace-rows/RowMenu.svelte";

  const TEMPORARY_LABEL_HINT = "Its label lives in PADE - the folder keeps its path";

  // Recent projects: open-on-click rows with temp/project tags, the shared
  // row menu, and the inline-rename form driven by the shared lifecycle.
  // Renders nothing until there is history.
  const {
    recentProjects,
    labels,
    ides,
    lifecycle,
    onopen,
    onclear
  }: {
    recentProjects: string[];
    /** Friendly display labels per path (temp workspaces get auto-named). */
    labels: Record<string, string>;
    ides: Ide[];
    lifecycle: WorkspaceLifecycle;
    onopen: (target: { path: string }) => void;
    onclear: () => void;
  } = $props();

  // The moment the list was shown, so every row's "last accessed" age is
  // measured against the same instant.
  const shownAt = Date.now();
</script>

{#if recentProjects.length > 0}
  <section class="recent">
    <div class="recent-head">
      <h2>Recent</h2>
      <button class="clear" onclick={onclear}><Icon name="trash" /> Clear</button>
    </div>
    <ul class="recent-list">
      <!-- A deleted (or cleared) row collapses on its way out instead of
           blinking away, so the list visibly closes over it. -->
      {#each unique(recentProjects) as path (path)}
        <li class="row" out:collapseRow>
          {#if lifecycle.renaming === path}
            <form
              class="rename text-field-plate" onsubmit={async e => {
                e.preventDefault(); await lifecycle.commitRename(path);
              }}>
              <input
                aria-describedby={lifecycle.renameError ? "rename-error" : undefined}
                aria-invalid={lifecycle.renameError !== null}
                aria-label="Project name"
                bind:value={lifecycle.renameValue}
              />
              <button disabled={!lifecycle.renameValid} type="submit">Save</button>
              <button onclick={() => lifecycle.cancelRename()} type="button">Cancel</button>
              {#if lifecycle.renameError}
                <output id="rename-error" class="field-error rename-error">{lifecycle.renameError}</output>
              {/if}
            </form>
          {:else}
            <button
              class="recent-item"
              {@attach hint(() => (isTemporaryWorkspace(path) ? TEMPORARY_LABEL_HINT : ""))}
              onclick={() => onopen({ path })}
            >
              {#if isTemporaryWorkspace(path)}
                <TempBadge />
              {:else if lifecycle.isOwned(path)}
                <span class="project-tag">project</span>
              {/if}
              <span class="recent-name">{displayName({
                path,
                labels
              })}</span>
              <span
                class="recent-path" {@attach truncationTooltip({
                  tooltip: path
                })}>{path}</span>
              <LastAccessed now={shownAt} {path} />
              <LanguageBar {path} />
            </button>
            <OpenInEditorButton
              name={displayName({
                path,
                labels
              })} {ides} {path} />
            <RowMenu {lifecycle} {path} scope="recent" />
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .recent-head {
    display: flex;
    gap: 8px;
    justify-content: space-between;
    align-items: center;
  }

  .clear {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    padding: 4px 8px;
    border: none;
    border-radius: var(--radius-full);
    background: transparent;
    color: var(--on-surface-variant);
    font: inherit;
    font-size: 0.75rem;
    cursor: pointer;
    transition:
      color 150ms var(--ease),
      background 150ms var(--ease);

    &:hover {
      background: var(--critical-wash);
      color: var(--critical);
    }
  }

  /* Tighter than the shared 12px picker-section gap - canon groups the head and
     rows at 8px, and the rows sit 8px apart. */
  .recent {
    gap: 8px;
  }

  .recent-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;

    /* The recent list is unbounded, so a row out of view skips layout and paint
       entirely; `auto` remembers each row's real height once rendered. */
    > .row {
      contain-intrinsic-block-size: auto 40px;
      content-visibility: auto;
    }
  }

  /* Recent row - pill button, mono name, truncating path; fills on hover. */
  .recent-item {
    position: relative;
    display: flex;
    gap: 10px;
    align-items: center;
    inline-size: 100%;
    padding: 10px 12px;
    border: none;
    border-radius: var(--radius-medium);
    background: transparent;
    color: var(--on-surface);
    text-align: start;
    cursor: pointer;
    transition: background 150ms var(--ease);

    &:hover {
      background: var(--surface-2);
    }

    .recent-name {
      flex: none;
      font-family: var(--font-monospace);
      font-weight: 600;
      font-size: 0.8125rem;
    }

    .recent-path {
      overflow: hidden;
      color: var(--on-surface-variant);
      font-family: var(--font-monospace);
      font-size: 0.6875rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .project-tag {
    flex: none;
    color: var(--tertiary);
    font-weight: 700;
    font-size: 0.5625rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  /* Inline rename - the shared field plate with Save (primary) + Cancel. */
  .rename {
    --field-plate-padding-inline-end: 4px;

    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    inline-size: 100%;

    input {
      flex: 1;
      min-inline-size: 0;
      font-family: var(--font-monospace);
      font-weight: 600;
    }

    button {
      flex: none;
      padding: 6px 14px;
      border: none;
      border-radius: var(--radius-full);
      background: var(--primary);
      color: var(--on-primary);
      font: inherit;
      font-weight: 700;
      font-size: 0.75rem;
      cursor: pointer;
      transition: filter 150ms var(--ease);

      &:hover:not(:disabled) {
        filter: brightness(1.06);
      }

      &:disabled {
        opacity: 0.5;
        filter: none;
        cursor: default;
      }
    }

    button + button {
      padding: 6px 12px;
      background: transparent;
      color: var(--on-surface-variant);
      font-weight: 600;

      &:hover {
        background: var(--surface-3);
        filter: none;
      }
    }
  }

  /* The error sits on its own full-width line below the field + buttons
     (the row is flex; this breaks to a new line), clear of the plate's foot. */
  .rename-error {
    flex-basis: 100%;
    margin-block: 2px var(--field-padding-block);
  }
</style>
