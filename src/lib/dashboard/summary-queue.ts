// A project window's summaries, taken in turns: each pulse of a watched
// dashboard asks about at most one session, the stalest one due, so coming
// back to the dashboard never starts a burst.

import { isSummaryDue } from "@/lib/dashboard/agent-board";
import { SummaryReplyKind } from "@/lib/ipc/domains/agent";
import type { SummaryReply } from "@/lib/ipc/domains/agent";
import type { SessionStatus } from "@/lib/types/agent";

export interface SessionSummary {
  text: string | null;
  /** When the session was last looked at, whether or not that wrote anything. */
  at: number;
}

export function createSummaryQueue<Session extends { id: string }>({
  summaries,
  request
}: {
  /** Each session's last summary, by id - the caller's own (reactive) map. */
  summaries: Map<string, SessionSummary>;
  request: (session: Session) => Promise<SummaryReply>;
}) {
  let isAsking = false;

  function lastLook(session: Session) {
    return summaries.get(session.id)?.at ?? 0;
  }

  return {
    async pulse({
      sessions,
      statusOf,
      now
    }: {
      sessions: readonly Session[];
      statusOf: (session: Session) => {
        status: SessionStatus;
        statusSince: number;
      };
      now: number;
    }) {
      if (isAsking) {
        return;
      }

      const [stalest] = sessions
        .filter(session =>
          isSummaryDue({
            ...statusOf(session),
            summarizedAt: summaries.get(session.id)?.at ?? null,
            now
          })
        )
        .toSorted((first, second) => lastLook(first) - lastLook(second));
      if (stalest === undefined) {
        return;
      }

      isAsking = true;
      try {
        const reply = await request(stalest);
        if (reply.kind === SummaryReplyKind.enum.deferred) {
          return;
        }

        const isWritten = reply.kind === SummaryReplyKind.enum.written;
        summaries.set(stalest.id, {
          text: isWritten ? reply.text : (summaries.get(stalest.id)?.text ?? null),
          at: now
        });
      } catch (error) {
        console.warn("pade: could not summarize a session for the dashboard", error);
        summaries.set(stalest.id, {
          text: summaries.get(stalest.id)?.text ?? null,
          at: now
        });
      } finally {
        isAsking = false;
      }
    }
  };
}
