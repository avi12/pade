// Sending sessions to other PADE windows and taking in what they send here.
// One mechanism serves every case (lib/shell/handoff/window-handoff for the payload,
// `window_handoff.rs` for the PTY move): a live session shift-clicked in the
// rail moves into a new window, a whole window merges into another before it
// closes, and a conversation or chat shift-clicked reopens in a new window. A
// moved session keeps its process - only its owner changes - and the
// receiving window re-attaches its terminal.

import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { closeWindow } from "@/lib/ipc/platform";
import { liveSessionOf, snapshotSessionOf } from "@/lib/session/lifecycle/session-restore";
import {
  HandoffKind,
  handoffPayload,
  handoffProject,
  joinTargetOf,
  parseHandoffs
} from "@/lib/shell/handoff/window-handoff";
import type { SessionsHandoff, WindowHandoff } from "@/lib/shell/handoff/window-handoff";
import type { WindowSessions } from "@/lib/shell/sessions/windowSessions.svelte";
import { showToast } from "@/lib/stores/ui/toast.svelte";
import type { AgentSession } from "@/lib/types/agent";
import { WindowMode } from "@/lib/types/window";
import type { OpenTarget } from "@/lib/types/window";
import { createSerialQueue } from "@/lib/util/async/serial-queue";

/** What the shell lends the hand-offs. */
interface WindowHandoffsHost {
  windowSessions: Pick<WindowSessions, "activeId" | "adopt" | "release" | "sessions">;
  /** Enter a project beside the sessions already here (a conversation or chat
   *  handed to this window). */
  joinProject: (target: OpenTarget) => Promise<void>;
  /** Take in a project the handed sessions belong to - the backend records it
   *  as recently opened. */
  openWorkspace: (path: string) => Promise<void>;
  /** This window just gave away its last session. */
  onEmptiedByMove: () => void;
}

export function createWindowHandoffs(host: WindowHandoffsHost) {
  const { windowSessions } = host;
  // Taking hand-offs in and merging this window away run one at a time: each
  // reads the session list, awaits, and then changes it, so two interleaved
  // would adopt a hand-off twice or leave a just-adopted session behind.
  const enqueueHandoff = createSerialQueue();

  /** The hand-off that carries these live sessions, labels and all. */
  function sessionsHandoff(sessions: readonly AgentSession[]) {
    return {
      kind: HandoffKind.enum.sessions,
      sessions: sessions.map(snapshotSessionOf),
      activeId: windowSessions.activeId
    };
  }

  /** Drop what was handed away here, and leave the window to its picker when
   *  nothing is left. */
  function release(ids: readonly string[]) {
    windowSessions.release(ids);

    if (windowSessions.sessions.length === 0) {
      host.onEmptiedByMove();
    }
  }

  /** Open a new window that receives `handoff` (and the PTYs of `sessions`). */
  async function sendToNewWindow({ handoff, sessions }: { handoff: WindowHandoff; sessions: readonly AgentSession[] }) {
    try {
      await sendMessage(Command.WINDOW_CREATE, {
        mode: WindowMode.enum.handoff,
        path: handoffProject(handoff),
        sessions: sessions.map(session => session.id),
        payload: handoffPayload(handoff)
      });
    } catch (error) {
      console.warn("pade: could not open a window for the hand-off", error);
      showToast("Couldn't open a new window for that");
      return false;
    }

    return true;
  }

  /** Move one live session - still running - into a new window of its own. */
  async function moveToNewWindow(session: AgentSession) {
    const isSent = await sendToNewWindow({
      handoff: sessionsHandoff([session]),
      sessions: [session]
    });
    if (isSent) {
      release([session.id]);
    }
  }

  /** Reopen a conversation or a persisted chat in a new window on its project. */
  async function reopenInNewWindow(handoff: WindowHandoff) {
    await sendToNewWindow({
      handoff,
      sessions: []
    });
  }

  /** Move every session of this window into the open window `label`, then
   *  close this one - its sessions keep running there. */
  async function mergeInto(label: string) {
    await enqueueHandoff(async () => await mergeInTurn(label));
  }

  // A session opened here while a move was in flight is moved too, so none is
  // left behind when the window closes.
  async function mergeInTurn(label: string) {
    const handedIds = new Set<string>();
    function sessionsStillHere() {
      return windowSessions.sessions.filter(session => !handedIds.has(session.id));
    }

    let sessions = sessionsStillHere();
    while (sessions.length > 0) {
      const isMoved = await sendMessage(Command.WINDOW_HAND_OFF, {
        to: label,
        sessions: sessions.map(session => session.id),
        payload: handoffPayload(sessionsHandoff(sessions))
      });
      if (!isMoved) {
        showToast("That window is gone");
        return;
      }

      const ids = sessions.map(session => session.id);
      for (const id of ids) {
        handedIds.add(id);
      }

      windowSessions.release(ids);
      sessions = sessionsStillHere();
    }

    await closeWindow();
  }

  /** Take in one hand-off another window sent here. */
  async function receive(handoff: WindowHandoff) {
    await host.openWorkspace(handoffProject(handoff));

    if (handoff.kind === HandoffKind.enum.sessions) {
      adoptSessions(handoff);
      return;
    }

    await host.joinProject(joinTargetOf(handoff));
  }

  /** Take in live sessions, their PTYs already moved here, titled as they were. */
  function adoptSessions(handoff: SessionsHandoff) {
    windowSessions.adopt({
      adopted: handoff.sessions.map(saved =>
        liveSessionOf({
          saved,
          fallbackProject: saved.project
        })
      ),
      activeId: handoff.activeId
    });
  }

  /** Take every hand-off waiting for this window. True when there was any. */
  async function takeHandoffs() {
    return await enqueueHandoff(takeInTurn);
  }

  async function takeInTurn() {
    const handoffs = parseHandoffs(await sendMessage(Command.WINDOW_TAKE_HANDOFFS));
    for (const handoff of handoffs) {
      await receive(handoff);
    }

    return handoffs.length > 0;
  }

  // A running window is told when another hands it sessions (a merge).
  $effect(() =>
    onMessage(EventType.WINDOW_HANDOFF, async () => {
      await takeHandoffs();
    })
  );

  return {
    moveToNewWindow,
    reopenInNewWindow,
    mergeInto,
    takeHandoffs
  };
}
