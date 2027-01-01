// Pure order/index arithmetic behind the drag-to-reorder + drop-to-split feature.
// DOM-free, so it runs under vitest's node env and is the one authoritative home
// (DRY) for the math shared by the pointer-drag engine (`drag-reorder.ts`) and the
// session-tab → split drop (`TerminalPanes.svelte`). The engine measures geometry and drives
// the DOM imperatively; this module owns only the array/index math on drop.

/** Which half of a target pane a dragged tab lands on. Its own closed set - the
 *  panel-side `Side` in `@/lib/shell/side-panels` names a different concern, so no literal is
 *  shared. Lives here (not `types.ts`, which is IPC payloads) because it's a
 *  parameter of `paneInsertIndex` and a UI-only concern. */
export const DropSide = {
  LEFT: "left",
  RIGHT: "right"
} as const;
export type DropSide = (typeof DropSide)[keyof typeof DropSide];

/** The id array after moving the item at `fromIndex` to `toIndex`, where `toIndex`
 *  is counted among the *remaining* items (the dragged item is lifted out first).
 *  Returns the order unchanged when `fromIndex === toIndex`. */
export function reorderedIds({ ids, fromIndex, toIndex }: { ids: string[]; fromIndex: number; toIndex: number }) {
  const draggedId = ids[fromIndex];
  const rest = ids.filter((_, i) => i !== fromIndex);
  return [...rest.slice(0, toIndex), draggedId, ...rest.slice(toIndex)];
}

/** The id order to commit when a reorder drag is released. A normal drop always
 *  commits the full order - even a same-slot, below-threshold no-op, where
 *  `toIndex === fromIndex` makes `reorderedIds` return the list unchanged - so the
 *  caller re-syncs its state to the DOM the engine imperatively moved, never a
 *  shorter list (mirrors the design engine's `commitOrder`, which commits
 *  `lastOrder ?? ids.slice()`). Only a cancel (Escape / pointercancel) commits
 *  nothing, signalled by `null`. */
export function committedOrderOnDrop({
  ids,
  fromIndex,
  toIndex,
  cancelled: isCancelled
}: {
  ids: string[];
  fromIndex: number;
  toIndex: number;
  cancelled: boolean;
}) {
  if (isCancelled) {
    return null;
  }

  return reorderedIds({
    ids,
    fromIndex,
    toIndex
  });
}

/** The committed order squared with the list as it stands at commit time. A drag
 *  plans its order from the ids it measured on lift, but a session can close or
 *  arrive during the drag or its settle: an id no longer `live` is dropped, never
 *  resurrected, and a `live` id the plan never saw keeps its place after the
 *  item it now follows, never lost. */
export function reconciledOrder({ planned, live }: { planned: readonly string[]; live: readonly string[] }) {
  const liveIds = new Set(live);
  const order = planned.filter(id => liveIds.has(id));
  const plannedIds = new Set(planned);
  for (const [i, id] of live.entries()) {
    if (plannedIds.has(id)) {
      continue;
    }

    const iPrevious = i === 0 ? -1 : order.indexOf(live[i - 1] ?? "");
    order.splice(iPrevious + 1, 0, id);
  }

  return order;
}

/** Where the dragged item would land: the count of *other* items whose center
 *  sits before the dragged item's projected `draggedCenter` along the axis.
 *  `centers` holds the siblings' centers in visible order; the slot at `fromIndex`
 *  - the dragged item's slot - is excluded from the count. Feeding it the dragged
 *  item's *current* gap (not its origin) each move gives the drag its stickiness:
 *  a swapped item holds until the pointer crosses the neighbour's new center. */
export function insertionIndex({
  centers,
  fromIndex,
  draggedCenter
}: {
  centers: number[];
  fromIndex: number;
  draggedCenter: number;
}) {
  let iInsertion = 0;
  for (const [i, center] of centers.entries()) {
    const isBeforeDragged = i !== fromIndex && center < draggedCenter;
    if (isBeforeDragged) {
      iInsertion += 1;
    }
  }

  return iInsertion;
}

/** Which half of a target pane a pointer sits over: the left half lands the drop
 *  before the pane, the right half after it. The single geometry decision behind
 *  both the live drop-half highlight and the actual split insertion (DRY), kept
 *  pure so it's unit-tested without a DOM - the caller measures the pane's rect. */
export function paneDropSide({ pointerX, left, width }: { pointerX: number; left: number; width: number }) {
  return pointerX < left + width / 2 ? DropSide.LEFT : DropSide.RIGHT;
}

/** Index within the base list (`paneIds` with `draggedId` removed) at which to
 *  insert a tab dropped onto `targetId`'s `side`: the right half lands after the
 *  target, the left half before it. If the target isn't in the base list the tab
 *  appends. `draggedId` is filtered out first, so re-dropping an already-shown
 *  pane repositions it rather than duplicating. */
export function paneInsertIndex({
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
  const iTarget = base.indexOf(targetId);
  if (iTarget === -1) {
    return base.length;
  }

  return side === DropSide.RIGHT ? iTarget + 1 : iTarget;
}
