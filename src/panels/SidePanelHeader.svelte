<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { panelCount, panelRefresh } from "@/lib/stores/ui/sidePanel.svelte";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import { formatCount } from "@/lib/util/format";

  // One shared header for every side panel (DRY): title + the optional count and
  // refresh the open panel publishes through the sidePanel store.
  const { title }: { title: string } = $props();

  const count = $derived(panelCount());
  const refresh = $derived(panelRefresh());
  // A refresh still running (a pull from the remote takes a while) - the icon
  // spins and a second click waits for it.
  let isRefreshing = $state(false);
</script>

<header class="panel-head">
  <div class="panel-title">
    <h2>{title}</h2>
    {#if count !== null}
      <span class="panel-count">{formatCount(count)}</span>
    {/if}
  </div>
  {#if refresh}
    <button
      class="panel-refresh"
      {@attach hint(() => "Refresh")}
      aria-label="Refresh"
      disabled={isRefreshing}
      onclick={async () => {
        if (isRefreshing) {
          return;
        }

        isRefreshing = true;
        await refresh();
        isRefreshing = false;
      }}
    >
      <span class="refresh-icon" class:spin={isRefreshing}><Icon name="refresh" /></span>
    </button>
  {/if}
</header>

<style>
  /* Every header is the same height whether or not its panel publishes a
     refresh action: the title row reserves a control's worth of space, so Tasks
     and Git (which have the button) no longer stand 8px taller than Feed and
     Config (which don't), and switching panels never nudges the body down. */
  .panel-head {
    --panel-head-control-size: 28px;

    display: flex;
    flex-shrink: 0;
    gap: 8px;
    align-items: center;
    padding-block: 12px 10px;
    padding-inline: 16px;
  }

  .panel-title {
    display: flex;
    gap: 9px;
    align-items: center;
    min-block-size: var(--panel-head-control-size);

    h2 {
      margin: 0;
      font-weight: 700;
      font-size: 0.9375rem;

      @media (prefers-reduced-motion: no-preference) {
        :global(:root[data-palette="cyberpunk"]) &:hover {
          animation: var(--cyber-jitter-animation);
        }
      }

      /* Cyberpunk: the title is a tab - an accent fill with its right edge
         slanted off, the words in the tab's own ink, small and uppercase. */
      :global(:root[data-palette="cyberpunk"]) & {
        padding-block: 0.125rem;
        padding-inline: 0.625rem 1.125rem;
        background: var(--cyber-accent);
        color: var(--cyber-tab-foreground);
        clip-path: polygon(0 0, 100% 0, calc(100% - 10px) 100%, 0 100%);
        font-size: 0.75rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
    }
  }

  .panel-count {
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: var(--primary-container);
    color: var(--on-primary-container);
    font-weight: 700;
    font-size: 0.6875rem;
  }

  .panel-refresh {
    display: grid;
    place-items: center;
    block-size: var(--panel-head-control-size);
    inline-size: var(--panel-head-control-size);
    margin-inline-start: auto;
    border: none;
    border-radius: var(--radius-full);
    background: var(--surface-2);
    color: var(--on-surface-variant);
    cursor: pointer;
    transition: color 140ms var(--ease), background 140ms var(--ease);

    &:disabled {
      cursor: default;
    }

    &:hover:not(:disabled) {
      background: var(--surface-3);
      color: var(--on-surface);
    }

    .refresh-icon {
      display: inline-flex;
    }

    /* The global `spin` keyframe (theme.css); the global reduced-motion reset
       stops it for those who ask. */
    .spin {
      color: var(--primary);
      animation: spin 900ms linear infinite;
    }
  }
</style>
