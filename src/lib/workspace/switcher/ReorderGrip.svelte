<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import { beginReorder } from "@/lib/ui/drag/reorder/drag-reorder";
  import { Axis } from "@/lib/ui/drag/reorder/reorder-types";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";

  // The drag handle a reorderable switcher row leads with - a sibling of the
  // row button, so grabbing it never triggers the row's own click, and out of
  // the tab order since the keyboard has no drag. The row wrapper carrying
  // `idAttribute` is the reorder engine's drag sibling.
  const { isEnabled, itemSelector, idAttribute, oncommit }: {
    /** The list can be reordered right now - otherwise no grip is drawn. */
    isEnabled: boolean;
    /** Selects every draggable row among the siblings. */
    itemSelector: string;
    /** The attribute holding each row's id - what `oncommit` receives in order. */
    idAttribute: string;
    /** The drop landed: the row ids in their new order. */
    oncommit: (orderedIds: string[]) => void;
  } = $props();

  // Pixels a row's grip must travel before a press becomes a drag.
  const ROW_DRAG_THRESHOLD = 4;
</script>

{#if isEnabled}
  <button
    class="grip"
    {@attach hint(() => "Drag to reorder")}
    aria-hidden="true"
    onpointerdown={e => beginReorder({
      e,
      itemSelector,
      idAttribute,
      axis: Axis.VERTICAL,
      threshold: ROW_DRAG_THRESHOLD,
      onCommit: oncommit
    })}
    tabindex="-1"
    type="button"
  ><Icon name="grip" size={14} /></button>
{/if}

<style>
  /* Muted, brightens on hover; touch-action:none so a touch-drag grabs the
     handle rather than scrolling the list. */
  .grip {
    display: inline-flex;
    flex: none;
    align-items: center;
    align-self: stretch;
    padding-block: 0;
    padding-inline: 1px;
    border: 0;
    background: none;
    color: var(--on-surface-variant);
    opacity: 0.55;
    cursor: grab;
    touch-action: none;
    transition: color 120ms var(--ease), opacity 120ms var(--ease);

    &:hover {
      color: var(--on-surface);
      opacity: 1;
    }
  }
</style>
