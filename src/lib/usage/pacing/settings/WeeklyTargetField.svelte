<script lang="ts">
  import { prefs } from "@/lib/settings/settings.svelte";
  import { chooseWeeklyTarget, latestAccount } from "@/lib/stores/usage/accountReadings.svelte";
  import PercentSlider from "@/lib/ui/controls/PercentSlider.svelte";
  import {
    DEFAULT_WEEKLY_TARGET_PERCENTAGE,
    MAXIMUM_WEEKLY_TARGET_PERCENTAGE,
    MINIMUM_WEEKLY_TARGET_PERCENTAGE,
    WeeklyTargetPercentage
  } from "@/lib/usage/pacing/target/weekly-target";
  import { formatPercent } from "@/lib/util/format";
  import { parseInput } from "@/lib/validate";

  // How much of the weekly limit pacing spends by its reset, over the one pref,
  // with the headroom that leaves.
  const { agent }: {
    /** The active agent, whose running week the note speaks about. */
    agent: string;
  } = $props();

  const percentage = $derived(prefs.weeklyUsageTarget?.percentage ?? DEFAULT_WEEKLY_TARGET_PERCENTAGE);

  // A weekly limit whose running week spends more than the target is one the
  // target waits out.
  const waiting = $derived(
    latestAccount(agent)?.windows.find(window => window.kind === "weekly" && (window.budget ?? 0) > percentage)
  );

  // Each choice is judged against what is used right now, and moves running
  // sessions, so an unchanged value chooses nothing.
  async function apply(raw: string) {
    const chosen = parseInput({
      schema: WeeklyTargetPercentage,
      raw
    });
    const isNewChoice = chosen !== null && chosen !== percentage;
    if (isNewChoice) {
      await chooseWeeklyTarget(chosen);
    }
  }
</script>

<div class="field">
  <div class="field-row">
    <span class="target-text">
      <span class="field-label">Weekly usage target</span>
      <span class="note">Leaves {formatPercent(100 - percentage)} headroom</span>
    </span>
    <PercentSlider
      label="Weekly usage target"
      maximum={MAXIMUM_WEEKLY_TARGET_PERCENTAGE}
      minimum={MINIMUM_WEEKLY_TARGET_PERCENTAGE}
      onchoose={apply}
      value={percentage}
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
  .target-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .note {
    color: var(--on-surface-variant);
    font-size: 0.6563rem;
  }
</style>
