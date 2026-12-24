<!--
  Draws the `/buddy` pet's speech bubble on blank cells by the pet
  (`buddy-room`), so it covers no chat. PADE's plugin in that Claude session
  (`agents/buddy.rs`) hands over the words as data and keeps Claude from
  painting its own bubble over the chat. Where no blank spot holds it, it stands
  above the pet and fades while the pointer is over it. The bubble shows
  while the pet speaks and goes when it stops. A pure overlay: the terminal's
  buffer, selection and clicks are untouched.
-->
<script lang="ts">
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import { fallbackRoom, findRoom } from "@/lib/terminal/buddy/buddy-room";
  import type { RoomBox } from "@/lib/terminal/buddy/buddy-room";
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

  let line = $state<string | null>(null);
  let elBubble = $state<HTMLDivElement>();
  /** The pointer is over the bubble: it fades so the chat under it reads. */
  let isPointerOver = $state(false);
  /** Blank cells by the pet that hold the bubble, null while none do. */
  let room = $state.raw<RoomBox | null>(null);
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
    if (!attached || line === null) {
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

    // The blank cells nearest the pet that hold the words, read again as the
    // screen changes, so the bubble never covers the chat.
    function place({ grid, speech }: { grid: Terminal; speech: string }) {
      const buffer = grid.buffer.active;
      const cell = buffer.getNullCell();
      room = findRoom({
        grid: {
          rows: grid.rows,
          columns: grid.cols,
          isBlank({ row, column }) {
            const chars = buffer.getLine(buffer.viewportY + row)?.getCell(column, cell)?.getChars() ?? "";
            return chars.trim() === "";
          }
        },
        line: speech
      });
    }

    const placing = {
      grid: attached,
      speech: line
    };
    measure(attached);
    place(placing);
    const resized = attached.onResize(() => {
      measure(attached);
      place(placing);
    });
    const parsed = attached.onWriteParsed(() => place(placing));
    const scrolled = attached.onScroll(() => place(placing));
    return () => {
      resized.dispose();
      parsed.dispose();
      scrolled.dispose();
    };
  });

  // The bubble stays out of the pointer's way (clicks and selection pass
  // through), so whether the pointer is over it is read off the terminal.
  $effect(() => {
    const elTerminal = terminal?.element;
    if (!elTerminal || line === null) {
      return;
    }

    const controller = new AbortController();
    elTerminal.addEventListener(
      "pointermove",
      ({ clientX, clientY }) => {
        const area = elBubble?.getBoundingClientRect();
        const isInside =
          area !== undefined &&
            clientX >= area.left &&
            clientX <= area.right &&
            clientY >= area.top &&
            clientY <= area.bottom;
        isPointerOver = isInside;
      },
      { signal: controller.signal }
    );
    elTerminal.addEventListener("pointerleave", () => (isPointerOver = false), { signal: controller.signal });
    return () => {
      controller.abort();
      isPointerOver = false;
    };
  });

  // Where no blank spot holds it, it stands above the pet and fades while the
  // pointer is over it.
  const box = $derived(
    room ??
    fallbackRoom({
      rows,
      columns
    })
  );
</script>

{#if line !== null && box !== null && cellHeight > 0}
  <!-- Decorative, as the pet itself: its speech is already in the terminal's own accessibility tree. -->
  <div
    bind:this={elBubble}
    style:--bubble-left="{box.column * cellWidth}px"
    style:--bubble-bottom="{(box.row + box.rows) * cellHeight}px"
    style:--bubble-width="{box.columns * cellWidth}px"
    style:--cell-height="{cellHeight}px"
    style:--cell-width="{cellWidth}px"
    style:--terminal-font-family={fontFamily}
    style:--terminal-font-size="{fontSize}px"
    class="buddy-bubble"
    class:is-faded={isPointerOver}
    aria-hidden="true"
    dir="auto"
  >
    {line}
  </div>
{/if}

<style>
  /* Physical `top`/`left` on purpose: a cell grid has no writing mode. The
     bubble's bottom edge is fixed and it grows upwards as it wraps. */
  .buddy-bubble {
    position: absolute;
    top: var(--bubble-bottom);
    left: var(--bubble-left);
    z-index: 3; /* over the right-to-left overlay, which draws the rows underneath */
    box-sizing: border-box;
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
    transition: opacity 120ms var(--ease);
    translate: 0 -100%;

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }

    &.is-faded {
      opacity: 0.1;
    }
  }
</style>
