<script lang="ts">
  import { updatePrefs } from "@/lib/settings/prefs.svelte";
  import { prefs } from "@/lib/settings/settings.svelte";
  import { latestAccount, rereadPresence } from "@/lib/stores/usage/accountReadings.svelte";
  import { presenceReadingOf, usageAccountKey } from "@/lib/stores/usage/presence.svelte";
  import Segmented from "@/lib/ui/controls/Segmented.svelte";
  import { usageResetTime } from "@/lib/usage/groups/reset-time";
  import { absenceStatus, presenceStatus } from "@/lib/usage/pacing/presence/absence-status";

  // "Work more while I'm here": the switch, and what it is doing right now.
  const { agent }: {
    /** The active agent, whose weekly limit the line speaks about. */
    agent: string;
  } = $props();

  const SWITCH_LABEL = "Work more while I'm here";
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

  const isOn = $derived(prefs.workMoreWhileHere === true);

  const status = $derived.by(() => {
    const account = latestAccount(agent);
    const weekly = account?.windows.find(window => window.kind === "weekly");
    if (weekly === undefined) {
      return presenceStatus({
        reading: null,
        absence: null
      });
    }

    return presenceStatus({
      reading: presenceReadingOf({
        accountKey: usageAccountKey({
          agent,
          account
        }),
        windowKey: weekly.key
      }),
      absence: absenceStatus({
        plan: weekly.absences,
        resetAt: usageResetTime(weekly.resetsAt),
        now: Date.now()
      })
    });
  });
</script>

<div class="field">
  <div class="field-row">
    <span class="field-label">{SWITCH_LABEL}</span>
    <Segmented
      chosen={isOn}
      label={SWITCH_LABEL}
      onchoose={async value => {
        await updatePrefs({ workMoreWhileHere: value });
        await rereadPresence(agent);
      }}
      options={SWITCH_OPTIONS}
    />
  </div>
  {#if isOn}
    <output class="note">{status}</output>
  {:else}
    <span class="note">Spaces work out while you're away, so more of it happens while you're here</span>
  {/if}
</div>
