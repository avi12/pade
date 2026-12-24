// The shared vocabulary of an account round: what it has of one account's
// sessions, what it decides for them, and the loads and subagent steps it
// reads off the session reports (plan/ease, level and nudge all build on these).

import type { SubagentStep } from "@/lib/types/pacing";
import type { RoundPlan, SessionReport, SubagentSteps } from "@/lib/usage/pacing/engine/round/account-round-messages";

/** How the round keys one subagent: its session and its own id. */
export function subagentKey({ sessionId, subagentId }: { sessionId: string; subagentId: string }) {
  return `${sessionId}/${subagentId}`;
}

/** What a round has of one account's sessions. */
export interface AccountInputs {
  sessions: readonly SessionReport[];
  steps: SubagentSteps;
  /** When a round last stepped each session. */
  steppedAt: ReadonlyMap<string, number>;
  now: number;
}

/** What the round decided for one account. */
export interface AccountPlan {
  climb: RoundPlan["climb"];
  restore: string[];
  steps: SubagentSteps;
  /** The sessions that may start no subagent. */
  blocked: ReadonlySet<string>;
  hasStepped: boolean;
}

/** Every running subagent of an account's sessions, under its round key. */
export function subagentsOf(sessions: readonly SessionReport[]) {
  return sessions.flatMap(session =>
    session.subagents.map(subagent => ({
      key: subagentKey({
        sessionId: session.id,
        subagentId: subagent.id
      }),
      load: subagent.load
    }))
  );
}

/** A session's load: its own demand and its subagents'. */
export function totalLoad(session: SessionReport) {
  let total = session.load;
  for (const subagent of session.subagents) {
    total += subagent.load;
  }

  return total;
}

export function loadOfAll(sessions: readonly SessionReport[]) {
  let total = 0;
  for (const session of sessions) {
    total += totalLoad(session);
  }

  return total;
}

/** The steps `stepOf` leaves each of the sessions' running subagents. */
export function stepsOf({
  sessions,
  steps,
  stepOf
}: {
  sessions: readonly SessionReport[];
  steps: SubagentSteps;
  stepOf: (current: SubagentStep | undefined) => SubagentStep | null | undefined;
}) {
  const next: SubagentSteps = {};
  for (const { key } of subagentsOf(sessions)) {
    const step = stepOf(steps[key]);
    if (step !== undefined && step !== null) {
      next[key] = step;
    }
  }

  return next;
}

/** Whether the session was stepped after its window measured it. */
export function isStaleAfterStep({
  session,
  steppedAt
}: {
  session: SessionReport;
  steppedAt: AccountInputs["steppedAt"];
}) {
  return (steppedAt.get(session.id) ?? 0) > session.reportedAt;
}
