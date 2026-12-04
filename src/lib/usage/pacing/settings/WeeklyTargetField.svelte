<script lang="ts">
  import { prefs } from "@/lib/settings/settings.svelte";
  import { chooseWeeklyTarget, latestAccount } from "@/lib/stores/usage/accountReadings.svelte";
  import {
    DEFAULT_WEEKLY_TARGET_PERCENTAGE,
    MAXIMUM_WEEKLY_TARGET_PERCENTAGE,
    MINIMUM_WEEKLY_TARGET_PERCENTAGE,
    WeeklyTargetPercentage
  } from "@/lib/usage/pacing/target/weekly-target";
  import { formatPercent } from "@/lib/util/format";
  import { parseInput } from "@/lib/validate";

  // How much of the weekly limit pacing spends by its reset: a slider and a
  // number box over the one pref, with the headroom that leaves.
  const { agent }: {
    /** The active agent, whose running week the note speaks about. */
    agent: string;
  } = $props();

  const percentage = $derived(prefs.weeklyUsageTarget?.percentage ?? DEFAULT_WEEKLY_TARGET_PERCENTAGE);
  /** The slider's position while it is being dragged; the box follows it. */
  let dragged = $state<number | null>(null);
  const shown = $derived(dragged ?? percentage);

  // A weekly limit whose running week spends more than the target is one the
  // target waits out.
  const waiting = $derived(
    latestAccount(agent)?.windows.find(window => window.kind === "weekly" && (window.budget ?? 0) > percentage)
  );

  // Chosen on release, not while dragging: each choice is judged against what
  // is used right now, and moves running sessions.
  async function apply(raw: string) {
    const chosen = parseInput({
      schema: WeeklyTargetPercentage,
      raw
    });
    dragged = null;
    const isNewChoice = chosen !== null && chosen !== percentage;
    if (isNewChoice) {
      await chooseWeeklyTarget(chosen);
    }
  }
</script>

<div class="field">
  <div class="field-row">
    <span class="field-label">Weekly usage target</span>
    <span class="headroom">{formatPercent(100 - shown)} headroom</span>
  </div>
  <div class="field-row">
    <input
      class="slider"
      aria-label="Weekly usage target"
      max={MAXIMUM_WEEKLY_TARGET_PERCENTAGE}
      min={MINIMUM_WEEKLY_TARGET_PERCENTAGE}
      onchange={e => apply(e.currentTarget.value)}
      oninput={e => (dragged = e.currentTarget.valueAsNumber)}
      type="range"
      value={shown}
    />
    <input
      class="number text-field"
      aria-label="Weekly usage target percent"
      max={MAXIMUM_WEEKLY_TARGET_PERCENTAGE}
      min={MINIMUM_WEEKLY_TARGET_PERCENTAGE}
      onchange={async e => {
        const elBox = e.currentTarget;
        await apply(elBox.value);
        // A rejected entry snaps back to the saved value.
        elBox.value = String(percentage);
      }}
      type="number"
      value={shown}
    />
  </div>
  {#if waiting}
    <output class="note">
      Already at {formatPercent(waiting.utilization)}: this week may use up to {formatPercent(waiting.budget ?? percentage)},
      {formatPercent(percentage)} starts at the next weekly reset
    </output>
  {/if}
</div>

<style>
  .slider {
    flex: 1;
    accent-color: var(--primary);
  }

  .number {
    appearance: textfield;
    inline-size: calc(3ch + 1.5rem);
    font-weight: 700;
    text-align: end;
  }

  .headroom,
  .note {
    color: var(--on-surface-variant);
    font-size: 0.6563rem;
  }
</style>
