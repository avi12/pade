<script lang="ts">
  import { updatePrefs } from "@/lib/settings/prefs.svelte";
  import { prefs } from "@/lib/settings/settings.svelte";
  import { latestAccount, rereadPresence } from "@/lib/stores/usage/accountReadings.svelte";
  import { presenceBoostPercentage, presenceReadingOf } from "@/lib/stores/usage/presence.svelte";
  import PercentSlider from "@/lib/ui/controls/PercentSlider.svelte";
  import Segmented from "@/lib/ui/controls/Segmented.svelte";
  import {
    MAXIMUM_PRESENCE_BOOST_PERCENTAGE,
    MINIMUM_PRESENCE_BOOST_PERCENTAGE,
    PresenceBoostPercentage,
    presenceStatus
  } from "@/lib/usage/pacing/presence/presence-boost";
  import { parseInput } from "@/lib/validate";

  // "Work more while I'm here": the switch, how much faster, and what it is
  // doing right now - or why pacing is running as usual instead.
  const { agent }: {
    /** The active agent, whose weekly limit the line speaks about. */
    agent: string;
  } = $props();

  const SWITCH_OPTIONS = [
    {
      value: true,
      label: "On"
    },
    {
      value: false,
      label: "Off"
    }
  ] as const;

  const isOn = $derived(prefs.workMoreWhilePresent === true);
  const percentage = $derived(presenceBoostPercentage());

  const status = $derived.by(() => {
    const weekly = latestAccount(agent)?.windows.find(window => window.kind === "weekly");
    const reading = weekly
      ? presenceReadingOf({
        agent,
        windowKey: weekly.key
      })
      : null;
    return presenceStatus({
      reading,
      boostPercentage: percentage
    });
  });

  async function apply(raw: string) {
    const chosen = parseInput({
      schema: PresenceBoostPercentage,
      raw
    });
    const isNewChoice = chosen !== null && chosen !== percentage;
    if (isNewChoice) {
      await updatePrefs({ presenceBoostPercentage: chosen });
    }
  }
</script>

<div class="field">
  <div class="field-row">
    <span class="field-label">Work more while I'm here</span>
    <Segmented
      chosen={isOn}
      label="Work more while I'm here"
      onchoose={async value => {
        await updatePrefs({ workMoreWhilePresent: value });
        await rereadPresence(agent);
      }}
      options={SWITCH_OPTIONS}
    />
  </div>
  {#if isOn}
    <div class="field-row">
      <output class="note">{status}</output>
      <PercentSlider
        label="Pace boost while you're here"
        maximum={MAXIMUM_PRESENCE_BOOST_PERCENTAGE}
        minimum={MINIMUM_PRESENCE_BOOST_PERCENTAGE}
        onchoose={apply}
        value={percentage}
      />
    </div>
  {/if}
</div>

<style>
  .note {
    color: var(--on-surface-variant);
    font-size: 0.6563rem;
  }
</style>
