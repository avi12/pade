// Auto-retry on API error: when an agent CLI turn stops abruptly on a transient
// server-side failure - "API Error: 529", an overloaded_error, a 500/502/503, a
// dropped connection - nudge it to pick the work back up rather than leaving it
// wedged at the prompt. Every RETRY_MS we type "continue" into the stuck session
// while its context window still has room; once the window is nearly full another
// retry would only stall again, so we hand off to a fresh successor agent (the
// auto-handoff flow) and stop. The loop ends the moment the session is working
// again (the nudge took, or it self-recovered), the user submits a prompt of
// their own (`dismissApiError`), its tab is gone, or the stop
// turns out to be a usage limit - Claude Code reports that as "an API error"
// too, and nudging a limited session only hits the limit again, so waiting it
// out belongs to lib/stores/usage/usageResume. Opt-out rides the same prefs.autoResume
// switch as usage-limit auto-resume. This module owns detection and what a retry
// does; the timers, note and scan are the shared lib/stores/agent/recoveryLoop, and the
// app shell supplies sessions and the handoff through `RecoveryHost` and drives
// the scan from a component `$effect`.
//
// Claude says so itself: its `StopFailure` hook reports a turn that ended on an
// API error, with the error's type (`observeTurnFailure`), so its terminal is
// never read for one - tool output full of "connection error" or "status 503"
// would trip the sniffer. Every other agent's stop is read off its output.

import { SvelteMap } from "svelte/reactivity";

import { AgentId } from "@/lib/agent/agent-id";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { createRecoveryLoop } from "@/lib/stores/agent/recoveryLoop.svelte";
import type { RecoveryHit, RecoveryHost } from "@/lib/stores/agent/recoveryLoop.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { CONTINUE_PROMPT, hasUsageLimit, isUsageLimitStop } from "@/lib/stores/usage/usageResume.svelte";
import { SessionStatus } from "@/lib/types/agent";
import type { AgentSession, TurnFailure } from "@/lib/types/agent";

/** How often a stuck session is nudged to continue. */
const RETRY_MS = 30_000;

/** HTTP server-error status codes an abruptly-stopped agent turn surfaces. */
const SERVER_ERROR_STATUS = [500, 502, 503, 529] as const;

/** Phrase signals of an API-side failure. Deliberately NOT "limit reached" - a
 *  usage window running out is auto-resume's job (lib/stores/usage/usageResume). */
const API_ERROR_SIGNALS = [
  "api error",
  "overloaded_error", // the API's 529 payload type - not the bare English word
  "internal server error",
  "bad gateway",
  "service unavailable",
  "connection error",
  "connection reset",
  "econnreset",
  "network error"
] as const;

// A bare status code only counts next to an http/error keyword, so an incidental
// "500 modules built" in ordinary output never trips the sniffer. The trailing
// (?![0-9a-z]) also rejects a unit suffix, so a duration like "response: 500ms"
// (500 milliseconds, not an HTTP status) never counts.
const HTTP_STATUS_LEAD_IN = "(?:http|https|status|error|code|response)";
const API_ERROR_RE = new RegExp(
  `${API_ERROR_SIGNALS.join("|")}` +
    `|${HTTP_STATUS_LEAD_IN}[^0-9a-z]{0,6}(?:${SERVER_ERROR_STATUS.join("|")})(?![0-9a-z])`,
  "i"
);

/** The agents whose own hooks report a turn ending on an API error. */
const HOOK_REPORTING_AGENTS: readonly string[] = [AgentId.CLAUDE];

/** The error types worth a retry: the server's own failures, and the ones the
 *  agent can't name (a dropped connection). A usage limit is auto-resume's; an
 *  auth, billing or request error would only fail again. */
const RETRYABLE_FAILURES: readonly string[] = ["server_error", "unknown"];

/** A failure reported longer ago than this is history, not a stop to retry -
 *  one read back when the app or the pane starts. */
const STALE_FAILURE_MS = 5 * 60_000;

const hits = new SvelteMap<string, RecoveryHit>();
/** The newest hook-reported failure each session has acted on. */
const handledFailureAt = new SvelteMap<string, number>();

/** Whether a chunk of agent output is a transient API-side stop worth retrying -
 *  an "API Error", an overloaded/500/502/503/529 server error, or a dropped
 *  connection. Never a usage limit, even one worded as an API error (auto-resume's). */
export function parseApiError({ text }: { text: string }) {
  return API_ERROR_RE.test(text) && !isUsageLimitStop(text);
}

/** Feed a chunk of a session's PTY output through the API-error sniffer. A TUI
 *  repaints its error on every frame, so a session already marked (or already
 *  scheduled for retry) is left alone, as is one waiting out a usage limit. */
export function observeApiError({ id, chunk, agentId }: { id: string; chunk: string; agentId: string }) {
  const isReportedByHook = HOOK_REPORTING_AGENTS.includes(agentId);
  const isAlreadyHandled = isReportedByHook || hits.has(id) || hasUsageLimit(id);
  if (isAlreadyHandled) {
    return;
  }

  if (parseApiError({ text: chunk })) {
    hits.set(id, { isScheduled: false });
  }
}

/** A turn failure the agent's own hook reported: a fresh, retryable one marks
 *  the session for a retry, once. */
export function observeTurnFailure({ id, failure }: { id: string; failure: TurnFailure | null }) {
  if (failure === null) {
    return;
  }

  const isNew = failure.reportedAt > (handledFailureAt.get(id) ?? 0);
  const isFresh = Date.now() - failure.reportedAt < STALE_FAILURE_MS;
  const isRetryable = RETRYABLE_FAILURES.includes(failure.kind);
  handledFailureAt.set(id, Math.max(failure.reportedAt, handledFailureAt.get(id) ?? 0));
  const isRetryDue = isNew && isFresh && isRetryable && !hasUsageLimit(id);
  if (isRetryDue) {
    hits.set(id, { isScheduled: false });
  }
}

/** The user submitted something of their own - a new prompt, a `/new` - so the
 *  session is theirs again and must never be nudged to "continue" behind it.
 *  Also clears a false detection, which nothing else would ever end. */
export function dismissApiError(id: string) {
  hits.delete(id);
}

/** The auto-retry machinery, scoped to one app shell. The shell calls `check()`
 *  from a `$effect` and `dispose()` on destroy; `note` is the status line to show
 *  while a retry is pending ("" when idle). */
export function createApiErrorRetry(host: RecoveryHost) {
  const loop = createRecoveryLoop({
    host,
    hits,
    firstDelay: RETRY_MS,
    tick: retry,
    pendingNote: session => `${session.agent.label} stopped on an API error - retrying…`
  });
  registerSessionState({
    key: SessionStateKey.enum.apiError,
    state: {
      forget(id) {
        handledFailureAt.delete(id);
        loop.forget(id);
      }
    }
  });

  // One retry tick, RETRY_MS after the last. A session halted by an API error
  // sits idle at its prompt (`ready`), so the moment it reports `working` again
  // the nudge took hold (or it self-recovered) and we stop; an `exited` PTY can't
  // be retried, so we give up; a stop the usage-limit sniffer has since claimed
  // is waited out there, never nudged. Otherwise, while the context window has
  // room we type "continue"; once it's nearly full another retry would only stall
  // again, so we hand off to a fresh agent and stop.
  async function retry(session: AgentSession) {
    const id = session.id;
    const isRetryOver = !loop.isOpen(id) || isPastRetrying(sessionStatus(id)) || hasUsageLimit(id);
    if (isRetryOver) {
      loop.forget(id);
      return;
    }

    if (!loop.hasContextRoom(id)) {
      loop.forget(id);
      host.forceHandoff(session);
      return;
    }

    await nudge(id);
    loop.schedule({
      session,
      delay: RETRY_MS
    });
  }

  return {
    /** Status line shown while a retry is pending ("" when idle). */
    get note() {
      return loop.note;
    },
    check: loop.check,
    dispose: loop.dispose
  };
}

/** A session working again took the nudge (or self-recovered); an exited one
 *  can't be retried. Either way the retry loop is done with it. */
function isPastRetrying(status: SessionStatus) {
  return status === SessionStatus.enum.working || status === SessionStatus.enum.exited;
}

/** Type "continue" into the session. A failed write is no reason to stop: the
 *  next tick nudges again. */
async function nudge(id: string) {
  try {
    await sendMessage(Command.PTY_WRITE, {
      id,
      data: CONTINUE_PROMPT
    });
  } catch (error) {
    console.warn("pade: could not nudge a session stopped on an API error", error);
  }
}
