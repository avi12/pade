// Greedy three-tier packing for the session-tab strip (pure, DOM-free): tabs
// that fit render as full pills, the next few collapse to status dots, and the
// remainder lives behind a "+N" overflow popover. Pill widths are supplied by
// the caller (measured from an off-layout mirror row), so packing never feeds
// back into the layout it packs against.

/** Pixels between tab items. These sizes are the one source: SessionTabs hands
 *  them to its CSS as custom properties, so packing and layout cannot drift. */
export const TAB_GAP = 6;

export const DOT_BUTTON_WIDTH = 22;
export const MORE_BUTTON_WIDTH = 34;
export const ADD_BUTTON_WIDTH = 30;

/** A collapsed status-dot button plus its gap. */
export const DOT_SLOT = DOT_BUTTON_WIDTH + TAB_GAP;

/** The "+N" overflow button plus its gap. */
export const MORE_SLOT = MORE_BUTTON_WIDTH + TAB_GAP;

/** The trailing add-agent button plus its gap - always reserved at the end. */
export const ADD_SLOT = ADD_BUTTON_WIDTH + TAB_GAP;

/** How the strip splits: full pills, collapsed status dots, "+N" overflow. */
interface TabPack {
  visible: string[];
  dots: string[];
  more: string[];
}

/** Pack `ids` (in strip order) into the three tiers against `stripWidth`.
 *  `widthOf` supplies each tab's measured full-pill width; a `stripWidth` of 0
 *  (not yet measured) keeps every tab a full pill. */
export function packTabs({
  ids,
  widthOf,
  stripWidth
}: {
  ids: string[];
  widthOf: (id: string) => number;
  stripWidth: number;
}) {
  let total = 0;
  for (const [i, id] of ids.entries()) {
    total += widthOf(id) + (i > 0 ? TAB_GAP : 0);
  }

  const isEverythingFitting = stripWidth === 0 || total <= stripWidth;
  // Not measured yet counts as fitting: all tabs render as full pills.
  if (isEverythingFitting) {
    return {
      visible: [...ids],
      dots: [],
      more: []
    } satisfies TabPack;
  }

  // We know we'll overflow, so reserve room for the "+N" button.
  const budget = stripWidth - MORE_SLOT;
  const visible: string[] = [];
  let used = 0;
  for (const id of ids) {
    const next = used + widthOf(id) + (visible.length > 0 ? TAB_GAP : 0);
    if (next > budget) {
      break;
    }

    visible.push(id);
    used = next;
  }

  // Always keep at least one pill so the bar is never only a "+N".
  const isBarEmpty = visible.length === 0 && ids.length > 0;
  if (isBarEmpty) {
    visible.push(ids[0]);
    used = widthOf(ids[0]);
  }

  const rest = ids.slice(visible.length);
  const dots: string[] = [];
  let dotRoom = budget - used;
  for (const id of rest) {
    if (dotRoom < DOT_SLOT) {
      break;
    }

    dots.push(id);
    dotRoom -= DOT_SLOT;
  }

  return {
    visible,
    dots,
    more: rest.slice(dots.length)
  } satisfies TabPack;
}
