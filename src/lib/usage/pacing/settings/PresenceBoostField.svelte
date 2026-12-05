<script lang="ts">
  import { updatePrefs } from "@/lib/settings/prefs.svelte";
  import { prefs } from "@/lib/settings/settings.svelte";
  import { latestAccount, rereadPresence } from "@/lib/stores/usage/accountReadings.svelte";
  import {
    isBoostTooFast,
    paceRateOf,
    presenceBoostPercentage,
    presenceReadingOf,
    usageAccountKey
  } from "@/lib/stores/usage/presence.svelte";
  import PercentSlider from "@/lib/ui/controls/PercentSlider.svelte";
  import Segmented from "@/lib/ui/controls/Segmented.svelte";
  import { usageResetTime } from "@/lib/usage/groups/reset-time";
  import { presenceEffect } from "@/lib/usage/pacing/engine/usage-pace";
  import {
    absenceStatus,
    MAXIMUM_PRESENCE_BOOST_PERCENTAGE,
    MINIMUM_PRESENCE_BOOST_PERCENTAGE,
    PresenceBoostPercentage,
    presenceStatus,
    windowsHistoryNote
  } from "@/lib/usage/pacing/presence/presence-boost";
  import { parseInput } from "@/lib/validate";

  // "Work more while I'm away": the switch, how much faster, and what it is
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

  const isOn = $derived(prefs.workMoreWhileAway === true);
  const percentage = $derived(presenceBoostPercentage());
  const account = $derived(latestAccount(agent));
  const weekly = $derived(account?.windows.find(window => window.kind === "weekly"));
  const historyNote = $derived(windowsHistoryNote(weekly?.absences));

  const status = $derived.by(() => {
    if (weekly === undefined) {
      return presenceStatus({
        reading: null,
        effect: null
      });
    }

    const window = {
      accountKey: usageAccountKey({
        agent,
        account
      }),
      windowKey: weekly.key
    };
    return presenceStatus({
      reading: presenceReadingOf(window),
      effect: presenceEffect({
        window: weekly,
        rate: paceRateOf(window),
        now: Date.now()
      }),
      isTooHigh: isBoostTooFast(window),
      absence: absenceStatus({
        plan: weekly.absences,
        resetAt: usageResetTime(weekly.resetsAt),
        now: Date.now()
      })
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
    <span class="field-label">Work more while I'm away</span>
    <Segmented
      chosen={isOn}
      label="Work more while I'm away"
      onchoose={async value => {
        await updatePrefs({ workMoreWhileAway: value });
        await rereadPresence(agent);
      }}
      options={SWITCH_OPTIONS}
    />
  </div>
  {#if isOn}
    <div class="field-row">
      <output class="note">{status}</output>
      <PercentSlider
        label="Pace boost while you're away"
        maximum={MAXIMUM_PRESENCE_BOOST_PERCENTAGE}
        minimum={MINIMUM_PRESENCE_BOOST_PERCENTAGE}
        onchoose={apply}
        value={percentage}
      />
    </div>
    {#if historyNote !== null}
      <p class="note">{historyNote}</p>
    {/if}
  {/if}
</div>
