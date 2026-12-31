<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { SIDE_PANEL_TABS } from "@/lib/shell/side-panels";
  import type { Side } from "@/lib/shell/side-panels";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";

  // The top bar's segmented control: one tab per side panel; picking the open
  // one again closes it (`null` means no panel is open).
  let { side = $bindable() }: {
    side: Side | null;
  } = $props();
</script>

<div class="segmented-control" aria-label="Side panels" role="tablist">
  {#each SIDE_PANEL_TABS as tab (tab.id)}
    <button
      {@attach hint(() => tab.label)}
      aria-selected={side === tab.id}
      onclick={() => (side = side === tab.id ? null : tab.id)}
      role="tab"
    ><Icon name={tab.icon} /> <span>{tab.short}</span></button>
  {/each}
</div>

<style>
  .segmented-control {
    display: inline-flex;
    flex-shrink: 0;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius-full);
    background: var(--surface-2);

    button {
      display: inline-flex;
      gap: 6px;
      align-items: center;
      padding: 6px 12px;
      border: none;
      border-radius: var(--radius-full);
      background: transparent;
      color: var(--on-surface-variant);
      font: inherit;
      font-weight: 600;
      font-size: 0.75rem;
      cursor: pointer;
      transition: background 200ms var(--ease), color 200ms var(--ease);

      /* The jitter moves the button's contents, never the button: a translated
         button would hold its own tooltip's fixed bubble, drawing it over the
         button instead of below it. */
      @media (prefers-reduced-motion: no-preference) {
        :global(:root[data-palette="cyberpunk"]) &:hover > :global(*) {
          animation: var(--cyber-jitter-animation);
        }
      }

      /* The design writes these labels as they are, not shouted and tracked
         like the skin's other tabs. */
      :global(:root[data-palette="cyberpunk"]) & {
        letter-spacing: normal;
        text-transform: none;
      }
    }

    /* Selected tab - matched by state, not by qualifying the button type. */
    [aria-selected="true"] {
      background: var(--primary-container);
      color: var(--on-primary-container);
    }
  }
</style>
