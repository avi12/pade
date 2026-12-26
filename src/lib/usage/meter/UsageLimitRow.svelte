<script lang="ts">
  import Icon from "@/lib/Icon.svelte";
  import type { Limit } from "@/lib/usage/groups/usage-model";
  import { severityClass } from "@/lib/usage/meter/usage-meter";

  // One limit in an agent card: kind badge, bar, percent, then its countdown -
  // or, on the extra-usage row, the credits balance. The row lays out on the
  // card's shared grid (`display: contents`), so the columns line up down it.
  const { limit, isJustReset }: {
    limit: Limit;
    /** It just started over, so its number flashes. */
    isJustReset: boolean;
  } = $props();

  const percentTooltip = $derived.by(() => {
    if (limit.isUncapped) {
      return "Spent on extra usage this month";
    }

    return undefined;
  });
  const resetTooltip = $derived(limit.resetAt || undefined);
</script>

<div class={["limit severity", severityClass(limit.level)]}>
  <span class="limit-kind">{limit.kindShort}</span>
  <span class="limit-track">
    <span style:inline-size="{limit.percentage}%" class="limit-fill"></span>
  </span>
  <output class="limit-percent" class:just-reset={isJustReset} data-tooltip={percentTooltip}>{limit.reading}</output>
  {#if limit.balance}
    <span class="limit-balance" data-tooltip="Prepaid usage credits left to spend">
      <Icon name="wallet" />{limit.balance} left
    </span>
  {:else}
    <span class="limit-reset">
      {#if limit.boost}
        <span class="limit-boost" data-tooltip={limit.boostTooltip}>{limit.boost}</span>
      {/if}
      {#if limit.reset}
        <span class="limit-countdown" data-tooltip={resetTooltip}><Icon name="clock" />{limit.reset}</span>
      {/if}
    </span>
  {/if}
</div>

<style>
  .limit {
    display: contents;
  }

  /* A limit's single-letter kind badge (S / W / O), tinted neutral. */
  .limit-kind {
    display: inline-flex;
    flex: none;
    justify-content: center;
    align-items: center;
    block-size: 17px;
    min-inline-size: 17px;
    padding-inline: 3px;
    border-radius: 5px;
    background: var(--surface-3);
    color: var(--on-surface-variant);
    font-family: var(--font-monospace);
    font-weight: 800;
    font-size: 0.5625rem;

    /* Cyberpunk writes the kind letter bare, a mono mark in the gutter. */
    :global(:root[data-palette="cyberpunk"]) & {
      justify-content: flex-start;
      min-inline-size: 14px;
      padding-inline: 0;
      background: transparent;
      letter-spacing: 0.02em;
    }
  }

  .limit-track {
    display: block;
    overflow: clip;
    block-size: 7px;
    border-radius: var(--radius-full);
    background: var(--surface-3);

    :global(:root[data-palette="cyberpunk"]) & {
      block-size: 6px;
    }
  }

  .limit-fill {
    display: block;
    block-size: 100%;
    border-radius: var(--radius-full);
    background: var(--severity-color);
    transition: inline-size 300ms var(--ease), background 300ms var(--ease);
  }

  .limit-percent {
    min-inline-size: 2.5rem;
    color: var(--severity-color);
    font-weight: 700;
    font-size: 0.7188rem;
    text-align: end;
  }

  /* Clock + live "in …" countdown - or the credits balance - right-aligned to
     the card edge. */
  .limit-reset,
  .limit-balance {
    display: inline-flex;
    gap: 3px;
    align-items: center;
    justify-self: end;
    color: var(--on-surface-variant);
    font-size: 0.625rem;
    white-space: nowrap;
  }

  .limit-countdown {
    display: inline-flex;
    gap: 3px;
    align-items: center;
  }

  /* A running usage boost ("2x"): a small filled tag ahead of the countdown. */
  .limit-boost {
    padding-inline: 4px;
    border-radius: 4px;
    background: var(--primary-container);
    color: var(--on-primary-container);
    font-weight: 800;
    font-size: 0.5625rem;
    line-height: 1.5;

    :global(:root[data-palette="cyberpunk"]) & {
      border-radius: 0;
      letter-spacing: 0.04em;
    }
  }
</style>
