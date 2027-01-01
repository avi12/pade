// The status PADE shows for a session: its output-quiet reading, held at
// `working` while the agent itself still reports work in flight. The quiet
// reading alone drops to `ready` in every gap of 1.5 s, and a long think, a
// sub agent or a workflow leaves many such gaps, so the rail and the tab dot
// flickered between "needs you" and working. The agent's own busy report (its
// title glyph, see agentActivity.svelte.ts) spans the whole of that work.
// Flows that need the raw quiet reading (prompt-submit checks, idle gates)
// keep reading `sessionStatus`.

import { agentReportsBusy } from "@/lib/stores/agent/agentActivity.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { SessionStatus } from "@/lib/types/agent";

/** What to show for a session given its quiet reading and the agent's report. */
export function shownStatus({ status, isAgentBusy }: { status: SessionStatus; isAgentBusy: boolean }) {
  const isQuietButBusy = isAgentBusy && status === SessionStatus.enum.ready;
  return isQuietButBusy ? SessionStatus.enum.working : status;
}

/** What to show for a session in this window (reactive). */
export function shownSessionStatus(id: string) {
  return shownStatus({
    status: sessionStatus(id),
    isAgentBusy: agentReportsBusy(id)
  });
}
