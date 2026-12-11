<script lang="ts">
  import { updatePrefs } from "@/lib/settings/prefs.svelte";
  import {
    DEFAULT_CPU_HEADROOM_PERCENTAGE,
    DEFAULT_RAM_HEADROOM_PERCENTAGE,
    MAXIMUM_HEADROOM_PERCENTAGE,
    MINIMUM_HEADROOM_PERCENTAGE
  } from "@/lib/settings/prefs-bounds";
  import { prefs } from "@/lib/settings/settings.svelte";
  import { currentShortage, latestSystemLoad } from "@/lib/stores/system/resourceHeadroom.svelte";
  import { HeadroomResource } from "@/lib/types/system-load";
  import PercentSlider from "@/lib/ui/controls/PercentSlider.svelte";
  import Segmented from "@/lib/ui/controls/Segmented.svelte";
  import { HeadroomPercent, parseInput } from "@/lib/validate";

  // The share of memory and of CPU to keep free. Below it, running agents are
  // asked to fan out fewer subagents - the work goes on, only narrower
  // (lib/system/headroom/headroom-policy).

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

  const load = $derived(latestSystemLoad());
  const shortage = $derived(currentShortage());
  const shortageNote = $derived.by(() => {
    if (shortage === null) {
      return null;
    }

    const name = shortage.resource === HeadroomResource.enum.cpu ? "CPU" : "memory";
    const lead = `Short on ${name} now (${shortage.freePercent}% free)`;
    if (shortage.asked === 0) {
      return `${lead} - no agent is running more subagents than its share`;
    }

    const who = shortage.asked === 1 ? "1 agent was" : `${shortage.asked} agents were`;
    return `${lead} - ${who} asked to run fewer subagents`;
  });
  const memoryFree = $derived(load === null ? null : 100 - load.memoryUsedPercent);
  const cpuFree = $derived(load?.cpuBusyPercent == null ? null : 100 - load.cpuBusyPercent);

  const rows = $derived([
    {
      key: "ramHeadroom",
      label: "Keep memory free",
      fallback: DEFAULT_RAM_HEADROOM_PERCENTAGE,
      free: memoryFree,
      value: prefs.ramHeadroom ?? null
    },
    {
      key: "cpuHeadroom",
      label: "Keep CPU free",
      fallback: DEFAULT_CPU_HEADROOM_PERCENTAGE,
      free: cpuFree,
      value: prefs.cpuHeadroom ?? null
    }
  ] as const);

  async function applyHeadroom({ key, raw }: { key: "ramHeadroom" | "cpuHeadroom"; raw: string }) {
    const percent = parseInput({
      schema: HeadroomPercent,
      raw
    });
    if (percent === null) {
      return;
    }

    await updatePrefs({ [key]: percent });
  }
</script>

{#if shortageNote}
  <output class="field-hint">{shortageNote}</output>
{/if}

{#each rows as row (row.key)}
  <div class="field-row">
    <span class="field-text">
      <span class="field-label">{row.label}</span>
      <span class="field-hint">
        {#if row.free === null}
          Asks agents to run fewer subagents when less than this is free
        {:else}
          {row.free}% free now - asks agents to run fewer subagents below this
        {/if}
      </span>
    </span>
    <Segmented
      chosen={row.value !== null}
      label={row.label}
      onchoose={async isOn => await updatePrefs({ [row.key]: isOn ? row.fallback : null })}
      options={SWITCH_OPTIONS}
    />
  </div>
  {#if row.value !== null}
    <div class="field-row">
      <span class="field-text">
        <span class="field-label">At least</span>
      </span>
      <PercentSlider
        label={row.label}
        maximum={MAXIMUM_HEADROOM_PERCENTAGE}
        minimum={MINIMUM_HEADROOM_PERCENTAGE}
        onchoose={async raw => await applyHeadroom({
          key: row.key,
          raw
        })}
        value={row.value}
      />
    </div>
  {/if}
{/each}
