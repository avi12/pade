<!--
  Draws the `/buddy` pet's speech bubble on blank cells by the pet
  (`buddy-room`), so it covers no chat. PADE's plugin in that Claude session
  (`agents/buddy.rs`) hands over the words as data and keeps Claude from
  painting its own bubble over the chat. Where no blank spot holds it, it never
  covers the chat: the line goes to `spilledLine`, which the pane's session bar
  shows. The bubble shows while the pet speaks and goes when it stops. A pure
  overlay: the terminal's buffer, selection and clicks are untouched.
-->
<script lang="ts">
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import { findRoom } from "@/lib/terminal/buddy/buddy-room";
  import type { RoomBox } from "@/lib/terminal/buddy/buddy-room";
  import type { Terminal } from "@xterm/xterm";

  let {
    terminal,
    conversationId,
    isEnabled,
    spilledLine = $bindable(null)
  }: {
    /** Undefined until the terminal has been built and attached. */
    terminal: Terminal | undefined;
    /** The Claude conversation the pet speaks in. */
    conversationId: string | undefined;
    /** This session's agent is the one that has a pet. */
    isEnabled: boolean;
    /** What the pet says while no blank cells hold the bubble, for the pane to show elsewhere. */
    spilledLine?: string | null;
  } = $props();

  let line = $state<string | null>(null);
  /** Blank cells by the pet that hold the bubble, null while none do. */
  let room = $state.raw<RoomBox | null>(null);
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
    // An event says what the pet says now; the first read may have been
    // answered before it, so once one arrives the read's answer is stale.
    let isEventSeen = false;
    const stopListening = onMessage(EventType.AGENT_BUDDY_SPEECH_CHANGED, ({ data }) => {
      if (data.conversationId === conversation) {
        isEventSeen = true;
        line = data.line;
      }
    });
    // Listening first, then reading what the pet already says (a reattached
    // pane opens mid-bubble), so no line lands between the two.
    async function readCurrentSpeech(id: string) {
      await stopListening.ready();

      if (!isCurrent) {
        return;
      }

      const speech = await sendMessage(Command.AGENT_BUDDY_SPEECH, { conversationId: id });
      const isAnswerFresh = isCurrent && !isEventSeen;
      if (isAnswerFresh) {
        line = speech;
      }
    }

    queueMicrotask(async () => await readCurrentSpeech(conversation));
    return () => {
      isCurrent = false;
      stopListening();
      line = null;
    };
  });

  $effect(() => {
    const attached = terminal;
    if (!attached || line === null) {
      return;
    }

    function measure(grid: Terminal) {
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

  $effect(() => {
    const isHomeless = line !== null && room === null;
    spilledLine = isHomeless ? line : null;
  });
</script>

{#if line !== null && room !== null && cellHeight > 0}
  <!-- Decorative, as the pet itself: its speech is already in the terminal's own accessibility tree. -->
  <div
    style:--bubble-left="{room.column * cellWidth}px"
    style:--bubble-bottom="{(room.row + room.rows) * cellHeight}px"
    style:--bubble-width="{room.columns * cellWidth}px"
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
    translate: 0 -100%;
  }
</style>
