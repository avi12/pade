<script lang="ts">
  import { hint } from "@/lib/ui/tooltip/hint.svelte";

  // The "2x" tag of a limited-time usage boost, on a limit row and on the
  // agent's pill in the trigger.
  const { mark, tooltip }: {
    /** What the server labels the boost, e.g. "2x" or "Up to 2x". */
    mark: string;
    tooltip: string;
  } = $props();
</script>

<span class="usage-boost" {@attach hint(() => tooltip)}>{mark}</span>

<style>
  .usage-boost {
    flex: none;
    padding-inline: 4px;
    border-radius: 4px;
    background: var(--primary-container);
    color: var(--on-primary-container);
    font-weight: 800;
    font-size: 0.5625rem;
    line-height: 1.5;
    white-space: nowrap;

    :global(:root[data-palette="cyberpunk"]) & {
      border-radius: 0;
      letter-spacing: 0.04em;
    }
  }
</style>
