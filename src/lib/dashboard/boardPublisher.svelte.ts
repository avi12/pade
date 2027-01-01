// A project window's side of the agents dashboard (lib/dashboard/board/board-protocol):
// publish a snapshot of this window's agents whenever any of it changes, answer
// a dashboard that just opened or a window asking for a roll call (its left
// rail shows every window's sessions), bring a session's tab forward when the
// dashboard or another window's rail asks, and - on each pulse of a dashboard
// the user is in - keep each agent's AI summary fresh. Summaries cost a model
// call, so no one pays for them unwatched.

import { onDestroy, onMount, untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import { BOARD_CHANNEL, BoardMessageKind, parseBoardMessage } from "@/lib/dashboard/board/board-protocol";
import type { BoardMessage } from "@/lib/dashboard/board/board-protocol";
import { changedFiles } from "@/lib/dashboard/board/board-state";
import { createSummaryQueue } from "@/lib/dashboard/summary-queue";
import type { SessionSummary } from "@/lib/dashboard/summary-queue";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { windowLabel } from "@/lib/ipc/platform";
import { modelLabel } from "@/lib/model/model-label";
import type { WindowSessions } from "@/lib/shell/sessions/windowSessions.svelte";
import { sessionModel } from "@/lib/stores/agent/context.svelte";
import { awaitingChoice } from "@/lib/stores/session/sessionAttention.svelte";
import { sessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
import { shownSessionStatus } from "@/lib/stores/session/shown-status";
import { feedStore } from "@/lib/stores/workspace/change-feed/feed.svelte";
import type { AgentSession, SessionStatus } from "@/lib/types/agent";

/** A session not summarized yet. */
const NO_SUMMARY = {
  text: null,
  at: null
};

export function publishToBoard({
  project,
  projectLabel,
  windowSessions
}: {
  /** The window's open project; empty while none is. */
  project: () => string;
  projectLabel: () => string;
  windowSessions: WindowSessions;
}) {
  const channel = new BroadcastChannel(BOARD_CHANNEL);
  const label = windowLabel();
  const statusSince = new SvelteMap<
    string,
    {
      status: SessionStatus;
      at: number;
    }
  >();
  const summaries = new SvelteMap<string, SessionSummary>();
  /** Stands in for a status stamp not recorded yet, so the snapshot stays a pure
   *  read; the stamping effect writes the real one before the next publish. */
  const startedAt = Date.now();
  function isLiveSession(id: string) {
    return windowSessions.sessions.some(session => session.id === id);
  }

  const summaryQueue = createSummaryQueue({
    isLive: isLiveSession,
    summaries,
    request: (session: AgentSession) =>
      sendMessage(Command.SESSION_SUMMARIZE, {
        id: session.id,
        agent: session.agent.command,
        conversationId: session.conversationId ?? null
      })
  });

  function post(message: BoardMessage) {
    channel.postMessage(message);
  }

  function statusSinceOf(id: string) {
    return statusSince.get(id)?.at ?? startedAt;
  }

  function boardAgent(session: AgentSession) {
    const running = sessionModel(session.id);
    const summary = summaries.get(session.id) ?? NO_SUMMARY;
    return {
      id: session.id,
      agentId: session.agent.id,
      agentLabel: session.agent.label,
      name: sessionLabel(session.id) ?? session.agent.label,
      project: session.project,
      conversationId: session.conversationId,
      status: shownSessionStatus(session.id),
      isAwaitingChoice: awaitingChoice(session.id),
      model: running && modelLabel(running),
      summary: summary.text,
      summarizedAt: summary.at,
      statusSince: statusSinceOf(session.id)
    };
  }

  const snapshot = $derived.by(() => {
    const files = changedFiles(feedStore.events);
    return {
      label,
      project: project(),
      projectLabel: projectLabel(),
      agents: windowSessions.sessions.map(boardAgent),
      changedFiles: files.recent,
      changedFileCount: files.count,
      lastChangeAt: feedStore.events[0]?.ts ?? null
    };
  });

  function publish() {
    if (project() === "") {
      post({
        kind: BoardMessageKind.enum.windowGone,
        label
      });
      return;
    }

    post({
      kind: BoardMessageKind.enum.window,
      window: $state.snapshot(snapshot)
    });
  }

  // Stamp when each session's status last changed, so the dashboard can say
  // "working for 5m" and a summary can tell a fresh stop from an old one. The
  // moment of a change is an outside fact no derived value can read, so it is
  // recorded here - and a closed session's stamp and summary go with it.
  $effect(() => {
    const liveIds = windowSessions.sessions.map(session => session.id);
    untrack(() => {
      for (const id of [...statusSince.keys(), ...summaries.keys()]) {
        if (!liveIds.includes(id)) {
          statusSince.delete(id);
          summaries.delete(id);
        }
      }
    });

    for (const session of windowSessions.sessions) {
      const status = shownSessionStatus(session.id);
      if (statusSince.get(session.id)?.status !== status) {
        statusSince.set(session.id, {
          status,
          at: Date.now()
        });
      }
    }
  });

  $effect(publish);

  /** Bring a session's tab forward - into the active pane when it is already
   *  on screen in a split, else on its own. */
  function focusSession({ target, sessionId }: { target: string; sessionId: string }) {
    if (target !== label) {
      return;
    }

    if (windowSessions.paneIds.includes(sessionId)) {
      windowSessions.activeId = sessionId;
    } else if (windowSessions.isOpen(sessionId)) {
      windowSessions.select(sessionId);
    }
  }

  async function summarizeStalest() {
    await summaryQueue.pulse({
      sessions: windowSessions.sessions,
      statusOf: session => ({
        status: shownSessionStatus(session.id),
        statusSince: statusSinceOf(session.id)
      }),
      now: Date.now()
    });
  }

  // What each payload-free board signal does here.
  const signalReceivers: Partial<Record<BoardMessageKind, () => unknown>> = {
    [BoardMessageKind.enum.dashboardOpen]: publish,
    [BoardMessageKind.enum.rollCall]: publish,
    [BoardMessageKind.enum.dashboardInFront]: summarizeStalest
  };

  async function receive(message: BoardMessage) {
    if (message.kind === BoardMessageKind.enum.focus) {
      focusSession({
        target: message.label,
        sessionId: message.sessionId
      });
      return;
    }

    await signalReceivers[message.kind]?.();
  }

  onMount(() => {
    channel.onmessage = async event => {
      const parsed = parseBoardMessage(event.data);
      if (parsed.success) {
        await receive(parsed.data);
      }
    };
  });

  // The page is going away (closed, reloaded): take this window off the board.
  onMount(() => {
    function leave() {
      post({
        kind: BoardMessageKind.enum.windowGone,
        label
      });
    }

    addEventListener("pagehide", leave);
    return () => removeEventListener("pagehide", leave);
  });

  onDestroy(() => channel.close());
}
