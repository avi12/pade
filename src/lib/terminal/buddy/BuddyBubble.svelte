<!--
  Redraws the `/buddy` pet's speech bubble when Claude's own is painted over or has lost its frame.
  `lib/terminal/buddy/buddy-bubble` decides when that is and what the bubble said;
  this component only feeds it the screen and draws the answer. A pure overlay: the
  terminal's buffer, selection and clicks are untouched.
-->
<script lang="ts">
  import { createBubbleReader } from "@/lib/terminal/buddy/buddy-bubble";
  import type { PlacedBubble } from "@/lib/terminal/buddy/buddy-bubble";
  import type { Terminal } from "@xterm/xterm";

  const {
    terminal,
    isEnabled
  }: {
    /** Undefined until the terminal has been built and attached. */
    terminal: Terminal | undefined;
    /** This session's agent is the one that has a pet. */
    isEnabled: boolean;
  } = $props();

  let bubble = $state.raw<PlacedBubble | null>(null);
  let cellWidth = $state(0);
  let cellHeight = $state(0);
  // Read back off the terminal, so the bubble's metrics are the ones xterm lays out with.
  let fontFamily = $state<string | undefined>();
  let fontSize = $state<number | undefined>();

  // `onWriteParsed` fires at most once a frame, and for a hidden pane too - so a
  // bubble first drawn in a background tab is still remembered.
  $effect(() => {
    const attached = terminal;
    if (!isEnabled || !attached) {
      return;
    }

    const readBubble = createBubbleReader();
    function readScreen(grid: Terminal) {
      const buffer = grid.buffer.active;
      // Kept in a constant: reading `bubble` back would make the effect depend on it,
      // and every change would start a new reader that remembers nothing.
      const placed = readBubble({
        rows: grid.rows,
        columns: grid.cols,
        cellAt({ row, column }) {
          const cell = buffer.getLine(buffer.viewportY + row)?.getCell(column);
          return {
            text: cell?.getChars() || " ",
            isItalic: Boolean(cell?.isItalic())
          };
        }
      });
      bubble = placed;
      const size = grid.dimensions?.css.cell;
      if (!placed || !size) {
        return;
      }

      cellWidth = size.width;
      cellHeight = size.height;
      fontFamily = grid.options.fontFamily;
      fontSize = grid.options.fontSize;
    }

    // Read what is already up at once: a quiet session may not paint again for long.
    readScreen(attached);
    const parsed = attached.onWriteParsed(() => readScreen(attached));
    return () => {
      parsed.dispose();
      bubble = null;
    };
  });
</script>

{#if bubble}
  <!-- Decorative, as the pet itself: its speech is already in the terminal's own accessibility tree. -->
  <div
    style:--bubble-left="{bubble.column * cellWidth}px"
    style:--bubble-top="{bubble.row * cellHeight}px"
    style:--bubble-width="{bubble.columns * cellWidth}px"
    style:--cell-height="{cellHeight}px"
    style:--cell-width="{cellWidth}px"
    style:--terminal-font-family={fontFamily}
    style:--terminal-font-size="{fontSize}px"
    class="buddy-bubble"
    aria-hidden="true"
  >
    {#each bubble.lines as line, i (i)}
      <div class="line">{line}</div>
    {/each}
  </div>
{/if}

<style>
  /* Physical `top`/`left` on purpose: a cell grid has no writing mode. */
  .buddy-bubble {
    position: absolute;
    top: var(--bubble-top);
    left: var(--bubble-left);
    z-index: 3; /* over the right-to-left overlay, which draws the rows underneath */
    box-sizing: border-box;
    inline-size: var(--bubble-width);
    padding-block: calc(var(--cell-height) - 2px);
    padding-inline: calc(var(--cell-width) * 2 - 2px) 0;
    border: 2px solid var(--outline);
    border-radius: var(--radius-small);
    background: var(--code-background);
    color: var(--code-foreground);
    font-family: var(--terminal-font-family), var(--font-rtl-fallback);
    font-style: italic;
    font-size: var(--terminal-font-size);
    line-height: var(--cell-height);
    pointer-events: none;

    /* Claude already put right-to-left speech in the order it is read in. */
    .line {
      block-size: var(--cell-height);
      white-space: pre;
      unicode-bidi: isolate-override;
      direction: ltr;
    }
  }
</style>
