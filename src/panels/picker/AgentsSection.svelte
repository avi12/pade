<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { Command, sendMessage } from "@/lib/ipc/messaging";
  import { realAgents as toRealAgents } from "@/lib/types/agent";
  import type { Agent } from "@/lib/types/agent";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import { formatCount } from "@/lib/util/format";
  import AgentChips from "@/panels/picker/AgentChips.svelte";

  // Default-agent section: shows the window's one detected agent list (the
  // `agents` prop); Reload asks the backend to probe again, and a changed list
  // comes back through that same prop. A rescan flag drives the spinning
  // refresh icon + skeleton chips. The default-agent choice persists through
  // the parent via `onpick` and lands in the shared settings authority.
  const { agents, defaultAgent, onpick }: {
    agents: Agent[];
    defaultAgent: string | null;
    onpick: (agentId: string) => void;
  } = $props();

  let isScanning = $state(false);

  const realAgents = $derived(toRealAgents(agents));
  const isSkeletonShown = $derived(isScanning && realAgents.length === 0);
  const isEmptyShown = $derived(!isScanning && realAgents.length === 0);
  const agentStatus = $derived(agentStatusText());

  function agentStatusText() {
    if (isScanning) {
      return "Scanning installs…";
    }

    if (realAgents.length === 0) {
      return "No agents found";
    }

    return `${formatCount(realAgents.length)} detected on this machine`;
  }
</script>

<section class="master">
  <div class="master-head">
    <div class="master-title">
      <h2>Default agent</h2>
      <output class="agent-status">{agentStatus}</output>
    </div>
    <button
      class="rescan"
      class:scanning={isScanning}
      {@attach hint(() => "Rescan for installed agents")}
      aria-label="Rescan for installed agents"
      onclick={async () => {
        isScanning = true;
        try {
          await sendMessage(Command.AGENTS_REDETECT);
        } finally {
          isScanning = false;
        }
      }}
    ><Icon name="refresh" size={14} /> Reload</button>
  </div>

  {#if isSkeletonShown}
    <div class="agent-skeletons" aria-hidden="true">
      <span class="agent-skeleton"></span>
      <span style:animation-delay="0.15s" class="agent-skeleton"></span>
      <span style:animation-delay="0.3s" class="agent-skeleton"></span>
    </div>
  {:else if isEmptyShown}
    <p class="agent-empty">
      No supported agents were found on this machine. Install one (Claude
      Code, Codex, Antigravity CLI…) then press <strong>Reload</strong>.
    </p>
  {:else}
    <AgentChips agents={realAgents} ariaLabel="Default agent" {onpick} selected={defaultAgent} />
  {/if}
</section>

<style>
  .master-head {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    justify-content: space-between;
    align-items: center;
  }

  .master-title {
    display: flex;
    gap: 10px;
    align-items: baseline;
    min-inline-size: 0;
  }

  .agent-status {
    color: var(--on-surface-variant);
    font-size: 0.6875rem;
    white-space: nowrap;
  }

  /* The Reload pill (.rescan) is shared chrome - see picker/chrome.css. */

  /* Skeleton chips while the first scan runs. */
  .agent-skeletons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .agent-skeleton {
    block-size: 35px;
    border-radius: var(--radius-full);
    background: var(--surface-2);
    animation: pulse 1100ms var(--ease) infinite;

    &:nth-child(1) {
      inline-size: 112px;
    }

    &:nth-child(2) {
      inline-size: 86px;
    }

    &:nth-child(3) {
      inline-size: 98px;
    }
  }

  .agent-empty {
    margin: 0;
    padding: 14px 16px;
    border: 1px dashed var(--outline);
    border-radius: var(--radius-medium);
    background: var(--surface-2);
    color: var(--on-surface-variant);
    font-size: 0.8125rem;

    strong {
      color: var(--on-surface);
    }
  }

  /* The agent choice-chips live in picker/AgentChips.svelte. */
</style>
