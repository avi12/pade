// The dashboard's sort: the orders a user can pick and the window order each
// one yields.

import type { BoardWindow } from "@/lib/dashboard/board/board-protocol";
import { AgentState, agentState, stateRank } from "@/lib/dashboard/board/board-state";
import { z } from "@/lib/zod";

export const BoardSort = z.enum(["windows", "name", "attention", "activity"]);
export type BoardSort = z.infer<typeof BoardSort>;

/** The sort control's options, the stable ones first. Window order is the
 *  default: a card that moved every time its agent started or stopped could
 *  not be found again at a glance, so the live orders are the user's to pick. */
export const BOARD_SORTS = [
  {
    value: BoardSort.enum.windows,
    label: "Window order"
  },
  {
    value: BoardSort.enum.name,
    label: "Name"
  },
  {
    value: BoardSort.enum.attention,
    label: "Needs you first"
  },
  {
    value: BoardSort.enum.activity,
    label: "Recent activity"
  }
] as const;

/** A window's most urgent agent state - Exited for a window with none. */
function windowState(window: Pick<BoardWindow, "agents">) {
  let urgent: AgentState = AgentState.EXITED;
  for (const agent of window.agents) {
    const state = agentState(agent);
    if (stateRank(state) < stateRank(urgent)) {
      urgent = state;
    }
  }

  return urgent;
}

/** When anything last happened in a window: a file changed or an agent's
 *  state moved. */
function lastActivity(window: BoardWindow) {
  let latest = window.lastChangeAt ?? 0;
  for (const agent of window.agents) {
    latest = Math.max(latest, agent.statusSince);
  }

  return latest;
}

/** Each sort as a comparison; every one falls back to the project's name. */
function sortKeyComparison({ sort, order }: { sort: BoardSort; order: readonly string[] }) {
  function position(window: BoardWindow) {
    const index = order.indexOf(window.label);
    return index === -1 ? order.length : index;
  }

  const comparisons: Record<BoardSort, (left: BoardWindow, right: BoardWindow) => number> = {
    [BoardSort.enum.windows]: (left, right) => position(left) - position(right),
    [BoardSort.enum.name]: () => 0,
    [BoardSort.enum.attention]: (left, right) => stateRank(windowState(left)) - stateRank(windowState(right)),
    [BoardSort.enum.activity]: (left, right) => lastActivity(right) - lastActivity(left)
  };
  return comparisons[sort];
}

/** The windows in the order the dashboard shows them. `order` is the user's own
 *  "Open windows" order (window labels as `window_list` gives them - the one
 *  order the switcher and the Ctrl+Alt+[ / ] cycle read too); a window not in it
 *  yet sorts after. */
export function orderedWindows({
  windows,
  order,
  sort
}: {
  windows: Iterable<BoardWindow>;
  order: readonly string[];
  sort: BoardSort;
}) {
  const compare = sortKeyComparison({
    sort,
    order
  });
  return [...windows].sort(
    (first, second) => compare(first, second) || first.projectLabel.localeCompare(second.projectLabel)
  );
}
