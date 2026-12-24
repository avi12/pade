// The dashboard window's side of the agents board (lib/dashboard/board/board-protocol):
// announce itself so every project window publishes, and, only while the user
// is in it, pulse so they summarize. Following the windows' snapshots is the
// shared listener's job (lib/dashboard/boardWindows).

import { onMount } from "svelte";

import { BoardMessageKind } from "@/lib/dashboard/board/board-protocol";
import { createBoardWindows } from "@/lib/dashboard/boardWindows.svelte";
import { isPageInFront, SUMMARY_PULSE_MS } from "@/lib/dashboard/summary-queue";

export function createBoardReader() {
  const board = createBoardWindows({
    announcement: {
      kind: BoardMessageKind.enum.dashboardOpen
    }
  });

  onMount(() => {
    const pulse = setInterval(() => {
      if (isPageInFront(document)) {
        board.post({ kind: BoardMessageKind.enum.dashboardInFront });
      }
    }, SUMMARY_PULSE_MS);
    return () => clearInterval(pulse);
  });

  return board;
}
