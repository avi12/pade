<!--
  Draws the `/buddy` pet's speech bubble whole, over Claude's own, which the
  transcript can paint over or break. The words come as data from PADE's plugin
  in that Claude session (`agents/buddy.rs`), never off the screen: the bubble
  shows while the pet speaks and goes when it stops. A pure overlay: the
  terminal's buffer, selection and clicks are untouched.
-->
<script lang="ts">
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import { locateBubble } from "@/lib/terminal/buddy/buddy-placement";
  import type { BubbleBox } from "@/lib/terminal/buddy/buddy-placement";
  import type { Terminal } from "@xterm/xterm";

  const {
    terminal,
    conversationId,
    isEnabled
  }: {
    /** Undefined until the terminal has been built and attached. */
    terminal: Terminal | undefined;
    /** The Claude conversation the pet speaks in. */
    conversationId: string | undefined;
    /** This session's agent is the one that has a pet. */
    isEnabled: boolean;
  } = $props();

  // Claude's layout: the pet and its bubble share a region this wide at the
  // pane's bottom-right, the pet in the rows under the bubble.
  /** Columns of Claude's widest bubble, frame included. */
  const BUBBLE_COLUMNS = 39;
  /** Blank columns between the bubble and the pane's right edge. */
  const TRAILING_COLUMNS = 2;
  /** Rows the pet and its name take under the bubble. */
  const PET_ROWS = 5;

  let line = $state<string | null>(null);
  /** Where Claude's bubble was last seen, null until it has been. */
  let seen = $state.raw<BubbleBox | null>(null);
  let rows = $state(0);
  let columns = $state(0);
  let cellWidth = $state(0);
  let cellHeight = $state(0);
  // Read back off the terminal, so the bubble's metrics are the ones xterm lays out with.
  let fontFamily = $state<string | undefined>();
  let fontSize = $state<number | undefined>();

  $effect(() => {
    const conversation = conversationId;
    if (!isEnabled || conversation === undefined) {
      return;
    }

    let isCurrent = true;
    let stopListening: (() => void) | undefined;
    // Listening first, then reading what the pet already says (a reattached
    // pane opens mid-bubble), so no line lands between the two.
    async function follow(id: string) {
      const stop = await onMessage(EventType.AGENT_BUDDY_SPEECH_CHANGED, ({ data }) => {
        if (data.conversationId === id) {
          line = data.line;
        }
      });
      if (!isCurrent) {
        stop();
        return;
      }

      stopListening = stop;
      const speech = await sendMessage(Command.AGENT_BUDDY_SPEECH, { conversationId: id });
      if (isCurrent) {
        line = speech;
      }
    }

    queueMicrotask(async () => await follow(conversation));
    return () => {
      isCurrent = false;
      stopListening?.();
      line = null;
    };
  });

  $effect(() => {
    const attached = terminal;
    const speech = line;
    if (!attached || speech === null) {
      return;
    }

    function measure(grid: Terminal) {
      rows = grid.rows;
      columns = grid.cols;
      const size = grid.dimensions?.css.cell;
      cellWidth = size?.width ?? 0;
      cellHeight = size?.height ?? 0;
      fontFamily = grid.options.fontFamily;
      fontSize = grid.options.fontSize;
    }

    // Where Claude drew these words now, so PADE's bubble lies exactly over
    // its own; where none can be read, the last place they were seen.
    function place(grid: Terminal) {
      const buffer = grid.buffer.active;
      const box = locateBubble({
        grid: {
          rows: grid.rows,
          columns: grid.cols,
          cellAt({ row, column }) {
            const cell = buffer.getLine(buffer.viewportY + row)?.getCell(column);
            return {
              text: cell?.getChars() || " ",
              isItalic: Boolean(cell?.isItalic())
            };
          }
        },
        line: speech ?? ""
      });
      if (box) {
        seen = box;
      }
    }

    seen = null;
    measure(attached);
    place(attached);
    const resized = attached.onResize(() => {
      measure(attached);
      seen = null;
      place(attached);
    });
    const parsed = attached.onWriteParsed(() => place(attached));
    return () => {
      resized.dispose();
      parsed.dispose();
    };
  });

  // Claude's own layout, while none of the words has been seen yet: its widest
  // bubble at the pane's bottom-right, standing on the row above the pet.
  const box = $derived.by(() => {
    if (seen) {
      return seen;
    }

    const fallback: BubbleBox = {
      row: rows - PET_ROWS,
      column: columns - BUBBLE_COLUMNS - TRAILING_COLUMNS,
      rows: 0,
      columns: BUBBLE_COLUMNS
    };
    return fallback;
  });
  const hasRoom = $derived(box.column >= 0 && box.row > 0 && cellHeight > 0);
</script>

{#if line !== null && hasRoom}
  <!-- Decorative, as the pet itself: its speech is already in the terminal's own accessibility tree. -->
  <div
    style:--bubble-left="{box.column * cellWidth}px"
    style:--bubble-bottom="{(box.row + box.rows) * cellHeight}px"
    style:--bubble-width="{box.columns * cellWidth}px"
    style:--bubble-height="{box.rows * cellHeight}px"
    style:--cell-height="{cellHeight}px"
    style:--cell-width="{cellWidth}px"
    style:--terminal-font-family={fontFamily}
    style:--terminal-font-size="{fontSize}px"
    class="buddy-bubble"
    aria-hidden="true"
    dir="auto"
  >
    {line}
  </div>
{/if}

<style>
  /* Physical `top`/`left` on purpose: a cell grid has no writing mode. The
     bubble covers Claude's own and grows upwards should its words wrap longer. */
  .buddy-bubble {
    position: absolute;
    top: var(--bubble-bottom);
    left: var(--bubble-left);
    z-index: 3; /* over the right-to-left overlay, which draws the rows underneath */
    box-sizing: border-box;
    min-block-size: var(--bubble-height);
    inline-size: var(--bubble-width);
    padding-block: calc(var(--cell-height) - 2px);
    padding-inline: calc(var(--cell-width) * 2 - 2px);
    border: 2px solid var(--outline);
    border-radius: var(--radius-small);
    background: var(--code-background);
    color: var(--code-foreground);
    font-family: var(--terminal-font-family), var(--font-rtl-fallback);
    font-style: italic;
    font-size: var(--terminal-font-size);
    line-height: var(--cell-height);
    overflow-wrap: anywhere;
    pointer-events: none;
    unicode-bidi: plaintext;
    translate: 0 -100%;
  }
</style>
