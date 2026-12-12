<script lang="ts">
  import { Side, SIDE_PANEL_TABS } from "@/lib/shell/side-panels";
  import { startRunner } from "@/lib/stores/tasks/runners.svelte";
  import type { Agent } from "@/lib/types/agent";
  import LazyPanel from "@/lib/ui/LazyPanel.svelte";
  import ChangeFeed from "@/panels/ChangeFeed.svelte";
  import SidePanelHeader from "@/panels/SidePanelHeader.svelte";

  // The open side panel under its shared header. The Change Feed is the default
  // and loads with the app; the others load the first time they open.
  const { side, project, agent, agents, onshowpicker }: {
    side: Side;
    project: string;
    /** The active session's agent id, so Config shows its files. */
    agent: string;
    /** Installed agents, excluding the shell fallback. */
    agents: Agent[];
    /** Show the project picker over the running sessions (Config's setup card). */
    onshowpicker: () => void;
  } = $props();

  const title = $derived(SIDE_PANEL_TABS.find(tab => tab.id === side)?.label ?? "");
</script>

<aside class="side-pane">
  <SidePanelHeader {title} />

  <div class="panel-body">
    <!-- A panel that throws while it renders would otherwise abort the whole
         update, leaving the previous panel on screen under the new title. -->
    {#key side}
      <svelte:boundary>
        {#if side === Side.FEED}
          <ChangeFeed {project} />
        {:else if side === Side.VCS}
          <LazyPanel load={() => import("@/panels/VcsPanel.svelte")}>
            {#snippet children(VcsPanel)}
              <VcsPanel {project} />
            {/snippet}
          </LazyPanel>
        {:else if side === Side.TASKS}
          <LazyPanel load={() => import("@/panels/TasksPanel.svelte")}>
            {#snippet children(TasksPanel)}
              <!-- Run a project task as a streaming runner in the dock (not a
               throwaway terminal tab), so its output stays visible and can be
               piped into an agent. -->
              <TasksPanel
                onrun={async task => await startRunner({
                  ...task,
                  project
                })} {project} />
            {/snippet}
          </LazyPanel>
        {:else}
          <LazyPanel load={() => import("@/panels/ConfigPanel.svelte")}>
            {#snippet children(ConfigPanel)}
              <ConfigPanel {agent} {agents} {onshowpicker} {project} />
            {/snippet}
          </LazyPanel>
        {/if}
        {#snippet failed(error: unknown, reset: () => void)}
          <div class="failed">
            <p class="failed-headline">This panel hit an error</p>
            <p class="failed-detail">{String(error)}</p>
            <button onclick={reset}>Try again</button>
          </div>
        {/snippet}
      </svelte:boundary>
    {/key}
  </div>
</aside>

<style>
  .side-pane {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-block-size: 0;
    min-inline-size: 0;
    border-inline-start: 1px solid var(--outline);
    background: var(--surface);
    animation: panel-in 340ms var(--ease);

    @media (prefers-reduced-motion: no-preference) {
      :global(:root[data-palette="cyberpunk"]) & {
        animation: var(--cyber-glitch-in-animation);
      }
    }
  }

  .failed {
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-start;
    padding: 16px;
    color: var(--on-surface-variant);

    .failed-headline {
      margin: 0;
      color: var(--on-surface);
      font-weight: 600;
    }

    .failed-detail {
      margin: 0;
      font-size: 0.75rem;
      overflow-wrap: anywhere;
    }
  }

  .panel-body {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-block-size: 0;
  }
</style>
