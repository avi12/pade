// The listening side of the agents board (lib/dashboard/board/board-protocol), shared by
// the dashboard window and every project window's left rail: keep each other
// window's latest snapshot, drop a window once it leaves - by its own goodbye,
// or by no longer being among the open windows when one closed without saying
// so - and ask a window to bring one of its sessions forward.

import { onDestroy, onMount } from "svelte";

import {
  BOARD_CHANNEL,
  BoardMessageKind,
  NO_BOARD_WINDOWS,
  parseBoardMessage,
  windowsAfterMessage,
  windowsStillOpen
} from "@/lib/dashboard/board/board-protocol";
import type { BoardMessage, BoardWindow } from "@/lib/dashboard/board/board-protocol";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { windowLabel } from "@/lib/ipc/platform";
import { openWindows } from "@/lib/stores/window/openWindows.svelte";

export function createBoardWindows({
  announcement
}: {
  /** What this listener posts as it starts, so the windows publish to it. */
  announcement: BoardMessage;
}) {
  const channel = new BroadcastChannel(BOARD_CHANNEL);
  const ownLabel = windowLabel();
  // Replaced whole on every change (the pure rules return a new map), so a raw
  // state of an immutable map is all the reactivity it needs.
  let announced = $state.raw<ReadonlyMap<string, BoardWindow>>(NO_BOARD_WINDOWS);
  /** The open windows' labels in the switcher's order (`window_list`). */
  const order = $derived(openWindows.rows.map(listed => listed.label));
  // Until a list has landed, nothing can be known to have closed.
  const windows = $derived.by(() => {
    if (!openWindows.isLoaded) {
      return announced;
    }

    return windowsStillOpen({
      windows: announced,
      openLabels: order
    });
  });

  function post(message: BoardMessage) {
    channel.postMessage(message);
  }

  onMount(() => {
    channel.onmessage = event => {
      const parsed = parseBoardMessage(event.data);
      if (parsed.success) {
        announced = windowsAfterMessage({
          windows: announced,
          message: parsed.data,
          ownLabel
        });
      }
    };
    post(announcement);
  });

  $effect(() => openWindows.track());
  onDestroy(() => channel.close());

  return {
    get windows() {
      return windows;
    },
    /** The open windows' labels in the user's "Open windows" order. */
    get order() {
      return order;
    },
    post,
    /** Bring a window forward on the session the user picked. */
    focus: focusWindowSession
  };
}

/** Bring a window forward, on one of its sessions when given. */
export async function focusWindowSession({ label, sessionId }: { label: string; sessionId?: string }) {
  if (sessionId !== undefined) {
    const channel = new BroadcastChannel(BOARD_CHANNEL);
    channel.postMessage({
      kind: BoardMessageKind.enum.focus,
      label,
      sessionId
    } satisfies BoardMessage);
    channel.close();
  }

  await sendMessage(Command.WINDOW_FOCUS_LABEL, { label });
}
