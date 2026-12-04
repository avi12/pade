<script lang="ts">
  // A percentage as a slider and a number box over one value. The choice lands
  // on release or on leaving the box; while dragging, the box follows.
  const { label, minimum, maximum, value, onchoose }: {
    /** Names both inputs for assistive technology. */
    label: string;
    minimum: number;
    maximum: number;
    value: number;
    /** Takes the raw entry: the caller validates it and may reject it. */
    onchoose: (raw: string) => Promise<void>;
  } = $props();

  let dragged = $state<number | null>(null);
  const shown = $derived(dragged ?? value);
</script>

<div class="percent-control">
  <input
    class="percent-slider"
    aria-label={label}
    max={maximum}
    min={minimum}
    onchange={async e => {
      await onchoose(e.currentTarget.value);
      dragged = null;
    }}
    oninput={e => (dragged = e.currentTarget.valueAsNumber)}
    type="range"
    value={shown}
  />
  <span class="percent-value">
    <input
      class="percent-number text-field"
      aria-label={`${label} percent`}
      max={maximum}
      min={minimum}
      onchange={async e => {
        const elBox = e.currentTarget;
        await onchoose(elBox.value);
        // A rejected entry (out of band, not a number) snaps the box back to
        // the saved value instead of lying at rest.
        elBox.value = String(value);
      }}
      type="number"
      value={shown}
    />
  </span>
</div>

<style>
  .percent-control {
    display: inline-flex;
    flex: none;
    gap: 10px;
    align-items: center;

    .percent-slider {
      inline-size: 110px;
      accent-color: var(--primary);
    }

    /* The percent sign lives visually inside the box, after the digits. */
    .percent-value {
      position: relative;
      display: inline-flex;
      align-items: center;

      &::after {
        content: "%";
        position: absolute;
        inset-inline-end: 8px;
        color: var(--on-surface-variant);
        font-weight: 700;
        font-size: 0.75rem;
        pointer-events: none;
      }
    }

    .percent-number {
      appearance: textfield;

      /* Two digits plus the inset % suffix. ch tracks the real digit width, and
         the rest covers the field's padding and the room Chromium keeps for
         the hidden spin buttons, so "90" is never clipped to a lone digit. */
      inline-size: calc(3ch + 3.5rem);
      padding-inline-end: 1.375rem;
      font-weight: 700;
      text-align: end;
    }
  }
</style>
