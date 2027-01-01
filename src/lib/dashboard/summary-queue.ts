// A project window's summaries, taken in turns: each pulse of a watched
// dashboard asks about at most one session, the stalest one due, so coming
// back to the dashboard never starts a burst. Also the rules for when an agent
// is due one and how often a watched dashboard pulses.

import { SessionStatus, SummaryReplyKind } from "@/lib/types/agent";
import type { SummaryReply } from "@/lib/types/agent";

/** How often a dashboard the user is in says so, and so how often one summary
 *  may be asked for in each window. Sampled rather than driven by focus events,
 *  which fire in a flurry while a window is dragged. */
export const SUMMARY_PULSE_MS = 5000;

/** No summary is asked for sooner than this after the last one. */
const MINIMUM_SUMMARY_GAP_MS = 30_000;
/** A working agent's summary is refreshed this often. */
const WORKING_SUMMARY_REFRESH_MS = 2 * 60_000;

/** Whether the dashboard's page is on screen and has the keyboard focus - the
 *  backend checks the window itself again before anything is spent. */
export function isPageInFront(page: Pick<Document, "hidden" | "hasFocus">) {
  return !page.hidden && page.hasFocus();
}

/** Whether an agent's summary should be refreshed now: never more often than
 *  MINIMUM_SUMMARY_GAP_MS; a first one once it works or waits, a fresh one
 *  once it stops after a stretch of work, and a periodic one while it works. */
export function isSummaryDue({
  status,
  statusSince,
  summarizedAt,
  now
}: {
  status: SessionStatus;
  statusSince: number;
  summarizedAt: number | null;
  now: number;
}) {
  const isSummarizable = status === SessionStatus.enum.working || status === SessionStatus.enum.ready;
  if (!isSummarizable) {
    return false;
  }

  if (summarizedAt === null) {
    return true;
  }

  const sinceSummary = now - summarizedAt;
  if (sinceSummary < MINIMUM_SUMMARY_GAP_MS) {
    return false;
  }

  if (status === SessionStatus.enum.ready) {
    return statusSince > summarizedAt;
  }

  return sinceSummary >= WORKING_SUMMARY_REFRESH_MS;
}

export interface SessionSummary {
  text: string | null;
  /** When the session was last looked at, whether or not that wrote anything. */
  at: number;
}

export function createSummaryQueue<Session extends { id: string }>({
  summaries,
  request,
  isLive
}: {
  /** Each session's last summary, by id - the caller's own (reactive) map. */
  summaries: Map<string, SessionSummary>;
  request: (session: Session) => Promise<SummaryReply>;
  /** Whether the session is still open - a reply for one closed meanwhile is
   *  dropped rather than written back into the map. */
  isLive: (id: string) => boolean;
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

      function record(text: string | null) {
        if (!isLive(stalest.id)) {
          return;
        }

        summaries.set(stalest.id, {
          text,
          at: now
        });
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
        record(isWritten ? reply.text : (summaries.get(stalest.id)?.text ?? null));
      } catch (error) {
        console.warn("pade: could not summarize a session for the dashboard", error);
        record(summaries.get(stalest.id)?.text ?? null);
      } finally {
        isAsking = false;
      }
    }
  };
}
