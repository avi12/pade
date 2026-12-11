<script lang="ts">
  import { effective, updatePrefs } from "@/lib/settings/prefs.svelte";
  import { isCompactionEarly } from "@/lib/stores/agent/claudeCompaction.svelte";
  import Checkbox from "@/lib/ui/controls/Checkbox.svelte";
  import PercentSlider from "@/lib/ui/controls/PercentSlider.svelte";
  import { MAXIMUM_HANDOFF_PERCENTAGE, MINIMUM_HANDOFF_PERCENTAGE } from "@/lib/usage/context-level";
  import { HandoffPercent, parseInput } from "@/lib/validate";

  // The context fill that hands a session off to a fresh agent, over the one
  // pref.

  // The free-typed number is a trust boundary like any other field.
  async function applyHandoffPercentage(raw: string) {
    const percent = parseInput({
      schema: HandoffPercent,
      raw
    });
    if (percent === null) {
      return;
    }

    await updatePrefs({ handoffPct: percent });
  }
</script>

<div class="field-row">
  <label class="check">
    <Checkbox
      checked={effective.autoHandoff}
      onchange={checked => updatePrefs({ autoHandoff: checked })}
    />
    <span class="field-text">
      <span class="field-label">Auto-handoff</span>
      <span class="field-hint">
        {#if isCompactionEarly()}
          Off while Claude auto-compacts under 1M tokens, until you turn it on
        {:else}
          Cycles an agent to a fresh one before its context fills
        {/if}
      </span>
    </span>
  </label>
</div>

<div class="field-row">
  <span class="field-text">
    <span class="field-label">Auto-handoff at</span>
    <span class="field-hint">Context fill that cycles the agent to a fresh one</span>
  </span>
  <PercentSlider
    label="Auto-handoff threshold"
    maximum={MAXIMUM_HANDOFF_PERCENTAGE}
    minimum={MINIMUM_HANDOFF_PERCENTAGE}
    onchoose={applyHandoffPercentage}
    value={effective.handoffPercentage}
  />
</div>
