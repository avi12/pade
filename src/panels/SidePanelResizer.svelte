<script lang="ts">
  import {
    effective,
    SIDE_PANEL_DEFAULT_WIDTH,
    SIDE_PANEL_MAXIMUM_FRACTION,
    SIDE_PANEL_MINIMUM_WIDTH,
    updatePrefs
  } from "@/lib/settings/prefs.svelte";
  import { Key } from "@/lib/ui/keyboard/keys";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";

  // Draggable divider between the terminal area and the side panel. The
  // persisted width lives in prefs (SSOT). `dragWidth` is the width a live drag
  // holds without a backend write per frame, null otherwise, bound up to the
  // `.body` grid that derives its column from it (capped at 60% of the window by
  // a CSS clamp, so the terminal is never swallowed). Mirrors the design's
  // `panelW` + `startPanelResize`/`resetPanelW`.
  let { dragWidth = $bindable(null) }: {
    dragWidth?: number | null;
  } = $props();

  const NUDGE_PIXELS = 16;
  const BODY_SELECTOR = ".body";
  const PRIMARY_BUTTON = 0;

  let elResizer = $state<HTMLDivElement>();

  // While dragging the pointer is in charge of the frame; otherwise prefs are.
  const width = $derived(dragWidth ?? effective.sidePanelWidth);

  // `updatePrefs` holds the new width as pending at once, before its first
  // await, so releasing the drag right after calling this never shows the old
  // width. A failed settings write just keeps the width on screen; there is
  // nothing to undo.
  async function persistWidth(next: number) {
    await Promise.allSettled([updatePrefs({ sidePanelWidth: Math.round(next) })]);
  }

  // Clamp a proposed width to [min, 60% of the body] - the same ceiling the CSS
  // clamp enforces, so keyboard and pointer agree. The body is this resizer's
  // own layout grid, never the first `.body` elsewhere in the document.
  function clampWidth(proposed: number) {
    const elBody = elResizer?.closest<HTMLElement>(BODY_SELECTOR);
    const ceiling = elBody ? Math.round(elBody.getBoundingClientRect().width * SIDE_PANEL_MAXIMUM_FRACTION) : proposed;
    return Math.max(SIDE_PANEL_MINIMUM_WIDTH, Math.min(ceiling, Math.round(proposed)));
  }

  async function nudge(delta: number) {
    await persistWidth(clampWidth(width + delta));
  }

  async function reset() {
    await persistWidth(SIDE_PANEL_DEFAULT_WIDTH);
  }
</script>

<!-- A thin bar (var(--outline)) that grows to full-height --primary on hover /
     drag / focus. Sits on the grid boundary via the same clamp the column uses;
     double-click resets, arrows nudge. Mirrors the design's
     [data-resizehandle]/[data-resizebar]. -->
<!-- A focusable, keyboard-operable window-splitter is a valid ARIA separator
     widget (tabindex + aria-valuenow), so the non-interactive separator
     warnings are false positives here. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={elResizer}
  style:--side-panel-width="{width}px"
  class="panel-resize"
  {@attach hint(() => "Drag to resize · double-click to reset")}
  aria-label="Resize side panel (double-click to reset)"
  aria-orientation="vertical"
  aria-valuemin={SIDE_PANEL_MINIMUM_WIDTH}
  aria-valuenow={Math.round(width)}
  ondblclick={reset}
  onkeydown={async e => {
    if (e.key === Key.ARROW_LEFT) {
      e.preventDefault();
      await nudge(NUDGE_PIXELS);
    } else if (e.key === Key.ARROW_RIGHT) {
      e.preventDefault();
      await nudge(-NUDGE_PIXELS);
    } else if (e.key === Key.HOME) {
      e.preventDefault();
      await reset();
    }
  }}
  onpointerdown={e => {
    if (e.button !== PRIMARY_BUTTON || !(e.currentTarget instanceof HTMLElement)) {
      return;
    }

    e.preventDefault();
    const elHandle = e.currentTarget;
    elHandle.setPointerCapture(e.pointerId);
    dragWidth = width;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    function onMove(move: PointerEvent) {
      const elBody = elHandle.closest<HTMLElement>(BODY_SELECTOR);
      if (!elBody) {
        return;
      }

      dragWidth = clampWidth(elBody.getBoundingClientRect().right - move.clientX);
    }
    async function finish() {
      elHandle.removeEventListener("pointermove", onMove);
      elHandle.removeEventListener("pointerup", finish);
      elHandle.removeEventListener("pointercancel", finish);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      // Persist first (prefs hold it at once), then release the drag, so the
      // derived width moves straight to the final value, never the old one.
      const persisting = persistWidth(width);
      dragWidth = null;
      await persisting;
    }
    elHandle.addEventListener("pointermove", onMove);
    elHandle.addEventListener("pointerup", finish);
    elHandle.addEventListener("pointercancel", finish);
  }}
  role="separator"
  tabindex="0"
><span class="panel-resize-bar" aria-hidden="true"></span></div>

<style>
  /* Straddles the terminal/side-panel boundary. Positioned on the grid line via
     the same clamp the column uses, and pulled half its width left so the
     hit-area sits over the seam. Lives in `.body` (not the clipped `.side-pane`)
     so it can overhang the boundary. */
  .panel-resize {
    position: absolute;
    inset-block: 0;
    inset-inline-end: var(--side-panel-track);
    z-index: 20;
    display: flex;
    justify-content: center;
    align-items: center;
    inline-size: 11px;
    margin-inline-end: -5.5px;
    cursor: col-resize;
    touch-action: none;

    /* Follows the seam in step with the column tween on a double-click reset,
       held still during a live drag (see `[data-resizing]` below). */
    transition: inset-inline-end 250ms var(--ease);

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }

    /* Stacked top/bottom below this width - a vertical col-resize divider no
       longer maps to the layout, so hide it. */
    @media (width <= 720px) {
      display: none;
    }

    &:focus-visible {
      outline: none;
    }

    :global(.body[data-resizing]) & {
      transition: none;
    }

    /* A thin pill at rest; fills to full-height primary while hovered, dragged,
       or keyboard-focused (design's [data-resizebar] hover/active rule). */
    .panel-resize-bar {
      block-size: 36px;
      inline-size: 2px;
      border-radius: var(--radius-full);
      background: var(--outline);
      transition: background 150ms var(--ease), block-size 150ms var(--ease);

      @media (prefers-reduced-motion: reduce) {
        transition: none;
      }
    }

    &:hover .panel-resize-bar,
    &:active .panel-resize-bar,
    &:focus-visible .panel-resize-bar {
      block-size: 100%;
      background: var(--primary);
    }
  }
</style>
