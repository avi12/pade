// The agents dashboard's wire between windows: the one BroadcastChannel every
// project window publishes a snapshot of its agents on, the schemas of what
// travels on it, and the reducers that fold its messages into the windows the
// board knows.
//
// Every project window owns its own sessions, so the dashboard can't ask the
// backend what they are doing - each window publishes a snapshot of its agents
// on one BroadcastChannel (the windows share an origin), and the dashboard
// window listens. The dashboard announces itself so windows know someone is
// watching (and only then spend a model call summarizing their agents); a row
// click asks the owning window to bring that session's tab forward.

import { SessionStatus } from "@/lib/types/agent";
import { z } from "@/lib/zod";

export const BOARD_CHANNEL = "pade.agents-board";

const BoardAgent = z.object({
  id: z.string(),
  /** The agent's id, for its icon. */
  agentId: z.string(),
  agentLabel: z.string(),
  /** The tab's name - its AI or hand-given label, else the agent's. */
  name: z.string(),
  /** The project the session belongs to - a window holds several. */
  project: z.string(),
  /** The conversation it runs, so another window's rail never also offers it
   *  as one to resume. */
  conversationId: z.string().optional(),
  status: SessionStatus,
  isAwaitingChoice: z.boolean(),
  /** The running model and effort as the tab's tag says it. */
  model: z.string().nullable(),
  summary: z.string().nullable(),
  summarizedAt: z.number().nullable(),
  /** When the status last changed. */
  statusSince: z.number()
});
export type BoardAgent = z.infer<typeof BoardAgent>;

const BoardWindow = z.object({
  label: z.string(),
  project: z.string(),
  projectLabel: z.string(),
  agents: z.array(BoardAgent),
  /** Distinct changed files in the project, newest first. */
  changedFiles: z.array(z.string()),
  changedFileCount: z.number(),
  lastChangeAt: z.number().nullable()
});
export type BoardWindow = z.infer<typeof BoardWindow>;

export const BoardMessageKind = z.enum([
  "dashboardOpen",
  "dashboardInFront",
  "rollCall",
  "window",
  "windowGone",
  "focus"
]);
export type BoardMessageKind = z.infer<typeof BoardMessageKind>;

const BoardMessage = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal(BoardMessageKind.enum.dashboardOpen) }),
  // A project window that just opened asks the others what they run, for its
  // left rail - without counting as a watching dashboard (no summaries paid).
  z.object({ kind: z.literal(BoardMessageKind.enum.rollCall) }),
  // The one message summaries are paid on.
  z.object({ kind: z.literal(BoardMessageKind.enum.dashboardInFront) }),
  z.object({
    kind: z.literal(BoardMessageKind.enum.window),
    window: BoardWindow
  }),
  z.object({
    kind: z.literal(BoardMessageKind.enum.windowGone),
    label: z.string()
  }),
  z.object({
    kind: z.literal(BoardMessageKind.enum.focus),
    label: z.string(),
    sessionId: z.string()
  })
]);
export type BoardMessage = z.infer<typeof BoardMessage>;

/** Another window's message is a trust boundary like any other. */
export function parseBoardMessage(raw: unknown) {
  return BoardMessage.safeParse(raw);
}

/** The board before any window has reported. */
export const NO_BOARD_WINDOWS: ReadonlyMap<string, BoardWindow> = new Map();

/** The windows known to the board after `message`: a snapshot replaces its
 *  window's last one, a goodbye drops it, anything else changes nothing. The
 *  same map comes back for the listener's own window - a channel delivers a
 *  window's posts to its other listeners too - and for a snapshot that repeats
 *  the last one, so neither redraws what reads the board. */
export function windowsAfterMessage({
  windows,
  message,
  ownLabel
}: {
  windows: ReadonlyMap<string, BoardWindow>;
  message: BoardMessage;
  ownLabel: string;
}) {
  if (message.kind === BoardMessageKind.enum.window) {
    const isOwnWindow = message.window.label === ownLabel;
    const isRepeat = JSON.stringify(windows.get(message.window.label)) === JSON.stringify(message.window);
    if (isOwnWindow || isRepeat) {
      return windows;
    }

    return new Map(windows).set(message.window.label, message.window);
  }

  const isKnownWindowGone = message.kind === BoardMessageKind.enum.windowGone && windows.has(message.label);
  if (isKnownWindowGone) {
    const next = new Map(windows);
    next.delete(message.label);
    return next;
  }

  return windows;
}

/** The windows still open - one that closed without saying goodbye (a crash,
 *  a kill) leaves the board once `window_list` no longer lists it. */
export function windowsStillOpen({
  windows,
  openLabels
}: {
  windows: ReadonlyMap<string, BoardWindow>;
  openLabels: readonly string[];
}) {
  const isEveryWindowOpen = [...windows.keys()].every(label => openLabels.includes(label));
  if (isEveryWindowOpen) {
    return windows;
  }

  return new Map([...windows].filter(([label]) => openLabels.includes(label)));
}

/** A session another PADE window runs, with the window it runs in. */
export type ElsewhereSession = BoardAgent & { windowLabel: string };

/** Every session the other windows run, for this window's left rail. */
export function elsewhereSessions({
  windows,
  ownLabel
}: {
  windows: ReadonlyMap<string, BoardWindow>;
  ownLabel: string;
}) {
  const sessions: ElsewhereSession[] = [];
  for (const [label, board] of windows) {
    if (label === ownLabel) {
      continue;
    }

    for (const agent of board.agents) {
      sessions.push({
        ...agent,
        windowLabel: label
      });
    }
  }

  return sessions;
}
