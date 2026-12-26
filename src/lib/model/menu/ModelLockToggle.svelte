<script lang="ts">
  // The model menu's lock: while on, usage pacing never switches the session's
  // model. It may still turn the effort down, rest or stop the session.

  import Icon from "@/lib/Icon.svelte";

  const { isLocked, ontoggle }: {
    isLocked: boolean;
    ontoggle: (isLocked: boolean) => Promise<void>;
  } = $props();
</script>

<button class="lock-row" class:locked={isLocked} aria-pressed={isLocked} onclick={async () => await ontoggle(!isLocked)}>
  <Icon name="lock" size={12} />
  {#if isLocked}
    <span class="label">Model locked - pacing turns only its effort</span>
  {:else}
    <span class="label">Lock the model against pacing</span>
  {/if}
</button>

<style>
  .lock-row {
    display: flex;
    gap: 8px;
    align-items: center;
    inline-size: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--on-surface-variant);
    font: inherit;
    font-size: 0.8125rem;
    text-align: start;
    cursor: pointer;

    &:hover {
      background: var(--surface-3);
    }

    &.locked {
      color: var(--primary);
    }
  }
</style>
