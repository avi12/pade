// Pure layout math behind the workspace's tabs and split panes: which sessions
// exist, which are shown side by side (`paneIds`, always a subset of the
// sessions) and which one is active. The shell's `windowSessions` owns that
// reactive state and assigns what these return; the decisions themselves stay DOM-free and
// unit-tested, next to the index math in `@/lib/ui/drag/reorder/reorder-order`.

import { sessionsOfProject } from "@/lib/session/chats/session-projects";
import type { DropSide } from "@/lib/ui/drag/reorder/reorder-order";
import { paneDropSide, paneInsertIndex } from "@/lib/ui/drag/reorder/reorder-order";
import type { AgentSession } from "@/lib/types/agent";

/** The workspace's tab and pane state, as the shell's `windowSessions` holds it. */
export interface PaneLayout {
  sessions: AgentSession[];
  paneIds: string[];
  activeId: string | null;
}

/** A shown pane and where it sits on screen. */
interface MeasuredPane {
  id: string;
  rectangle: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">;
}

/** The shown pane under a point, and which half of it. The live highlight and
 *  the actual drop both ask this, so the two never disagree. A collapsed pane
 *  (zero width) is never a target. */
export function paneAtPoint({ panes, x, y }: { panes: readonly MeasuredPane[]; x: number; y: number }) {
  const hit = panes.find(
    ({ rectangle }) =>
      rectangle.width > 0 && x >= rectangle.left && x <= rectangle.right && y >= rectangle.top && y <= rectangle.bottom
  );
  if (!hit) {
    return null;
  }

  return {
    id: hit.id,
    side: paneDropSide({
      pointerX: x,
      left: hit.rectangle.left,
      width: hit.rectangle.width
    })
  };
}

/** The pane order after a tab is dropped on one side of `targetId`; a tab that
 *  is already shown moves rather than duplicating. */
export function paneIdsAfterSplit({
  paneIds,
  draggedId,
  targetId,
  side
}: {
  paneIds: string[];
  draggedId: string;
  targetId: string;
  side: DropSide;
}) {
  const base = paneIds.filter(id => id !== draggedId);
  const iInsert = paneInsertIndex({
    paneIds,
    draggedId,
    targetId,
    side
  });
  return [...base.slice(0, iInsert), draggedId, ...base.slice(iInsert)];
}

/** The tab strip shows a prefix of `sessions` (the overflow tail stays put), so
 *  a reorder of the visible pills slots their new order back into the positions
 *  the visible set held. */
export function sessionsAfterReorder({ sessions, orderedIds }: { sessions: AgentSession[]; orderedIds: string[] }) {
  const bySessionId = new Map(sessions.map(session => [session.id, session] as const));
  const visibleIds = new Set(orderedIds);
  const queue = [...orderedIds];
  return sessions.map(session => {
    if (!visibleIds.has(session.id)) {
      return session;
    }

    const nextId = queue.shift();
    return (nextId ? bySessionId.get(nextId) : undefined) ?? session;
  });
}

/** The index `delta` steps from `index`, wrapping at both ends. */
export function wrappedIndex({ index, delta, count }: { index: number; delta: number; count: number }) {
  return (index + delta + count) % count;
}

/** The layout once one pane leaves the split (its session keeps running). The
 *  active pane falls back to the last one still shown. */
export function layoutWithoutPane({ layout, id }: { layout: PaneLayout; id: string }) {
  const paneIds = layout.paneIds.filter(paneId => paneId !== id);
  const activeId = layout.activeId === id ? (paneIds.at(-1) ?? null) : layout.activeId;
  return {
    ...layout,
    paneIds,
    activeId
  };
}

/** Who takes the front when the active session leaves: a pane still shown,
 *  else the newest session of the leaving one's project - so closing a tab
 *  keeps the window in its project while it has one - else the newest. */
function nextActiveId({
  sessions,
  paneIds,
  leaving
}: {
  sessions: readonly AgentSession[];
  paneIds: readonly string[];
  leaving: AgentSession | undefined;
}) {
  const sameProject =
    leaving === undefined
      ? []
      : sessionsOfProject({
          sessions,
          project: leaving.project
        });
  return paneIds.at(-1) ?? (sameProject.at(-1) ?? sessions.at(-1))?.id ?? null;
}

/** The layout once a session is gone for good - see `layoutWithoutSessions`. */
export function layoutWithoutSession({ layout, id }: { layout: PaneLayout; id: string }) {
  return layoutWithoutSessions({
    layout,
    ids: new Set([id])
  });
}

/** The layout once sessions are gone for good - a closed tab, or a relocation
 *  or deleted folder ending a whole project's. The active session falls back
 *  as `nextActiveId` says: a pane still shown, else its project's newest, else
 *  - its project gone - the newest session of another. A split emptied by it
 *  shows that fallback, so the terminal area never goes blank while a session
 *  remains. */
export function layoutWithoutSessions({ layout, ids }: { layout: PaneLayout; ids: ReadonlySet<string> }) {
  const sessions = layout.sessions.filter(session => !ids.has(session.id));
  const paneIds = layout.paneIds.filter(paneId => !ids.has(paneId));
  const isActiveRemoved = layout.activeId !== null && ids.has(layout.activeId);
  const activeId = isActiveRemoved
    ? nextActiveId({
        sessions,
        paneIds,
        leaving: layout.sessions.find(session => session.id === layout.activeId)
      })
    : layout.activeId;
  const isSplitEmptied = paneIds.length === 0 && activeId !== null;
  return {
    sessions,
    paneIds: isSplitEmptied ? [activeId] : paneIds,
    activeId
  };
}
