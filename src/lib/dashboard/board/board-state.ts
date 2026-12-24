// What the board reads off its windows at a glance: each agent's state, the
// tally across every window, a project card's one-line facts and the changed
// files a window reports.

import type { BoardAgent, BoardWindow } from "@/lib/dashboard/board/board-protocol";
import { SessionStatus } from "@/lib/types/agent";
import { formatAge, formatQuantity } from "@/lib/util/format";

/** How many changed files a window's card names. */
const RECENT_FILE_COUNT = 5;

/** What an agent amounts to at a glance, most urgent first. */
export const AgentState = {
  WAITING: "waiting",
  WORKING: "working",
  STARTING: "starting",
  READY: "ready",
  EXITED: "exited"
} as const;
export type AgentState = (typeof AgentState)[keyof typeof AgentState];

const AGENT_STATE_ORDER: readonly AgentState[] = [
  AgentState.WAITING,
  AgentState.WORKING,
  AgentState.STARTING,
  AgentState.READY,
  AgentState.EXITED
];

/** What the dashboard calls each state. */
export const AGENT_STATE_TEXT: Record<AgentState, string> = {
  [AgentState.WAITING]: "Needs you",
  [AgentState.WORKING]: "Working",
  [AgentState.STARTING]: "Starting",
  [AgentState.READY]: "Idle",
  [AgentState.EXITED]: "Exited"
};

const STATE_OF_STATUS: Record<SessionStatus, AgentState> = {
  [SessionStatus.enum.starting]: AgentState.STARTING,
  [SessionStatus.enum.working]: AgentState.WORKING,
  [SessionStatus.enum.ready]: AgentState.READY,
  [SessionStatus.enum.exited]: AgentState.EXITED
};

/** An agent waiting on the user's choice outranks whatever its status says. */
export function agentState(agent: Pick<BoardAgent, "status" | "isAwaitingChoice">) {
  if (agent.isAwaitingChoice) {
    return AgentState.WAITING;
  }

  return STATE_OF_STATUS[agent.status];
}

/** How the dashboard orders its project cards. */

/** Where a state sits in the urgency order - lower is more urgent. */
export function stateRank(state: AgentState) {
  return AGENT_STATE_ORDER.indexOf(state);
}

/** How many agents are in each state across every window - the states that
 *  have any, most urgent first. */
export function boardTally(windows: Iterable<BoardWindow>) {
  const states: AgentState[] = [];
  for (const window of windows) {
    for (const agent of window.agents) {
      states.push(agentState(agent));
    }
  }

  return AGENT_STATE_ORDER.map(state => ({
    state,
    count: states.filter(counted => counted === state).length
  })).filter(entry => entry.count > 0);
}

/** A project card's one-line facts: its agents, the files they changed, and
 *  how long ago the last change landed. */
export function windowFacts({ board, now }: { board: BoardWindow; now: number }) {
  const facts = [
    formatQuantity({
      count: board.agents.length,
      noun: "agent"
    }),
    `${formatQuantity({
      count: board.changedFileCount,
      noun: "file"
    })} changed`
  ];
  if (board.lastChangeAt !== null) {
    facts.push(
      `last ${formatAge({
        stamp: board.lastChangeAt,
        now
      })} ago`
    );
  }

  return facts.join(" · ");
}

/** The distinct paths among change events (newest first), the latest few kept. */
export function changedFiles(events: readonly { path: string }[]) {
  const paths = [...new Set(events.map(event => event.path))];
  return {
    recent: paths.slice(0, RECENT_FILE_COUNT),
    count: paths.length
  };
}
