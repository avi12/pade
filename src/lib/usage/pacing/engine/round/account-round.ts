// One account-wide pacing round over every live session in every PADE window,
// and every subagent those sessions run - pure, so each rule is tested on its
// own (lib/stores/usage/usageAccountRound carries it between the windows). This
// module composes the round: `leader` picks the planning window, plan/`ease`,
// `level` and `nudge` plan one account each way, `throttle` words the result.
//
// An account's burn is one number for all of it, so its slowdown is one
// decision. Each window owns its own sessions - only it can switch a session's
// model or stop it - so each window reports what its sessions demand and what
// their steps would save, and ONE window, the leader (the open window whose
// label sorts first among those reporting), plans the round for all of them:
//
//   * over pace, every session may spend up to the same level (`water-level`),
//     its load being its own demand plus its subagents'. A session at or under
//     the level is left alone: no step, no rest, no hold, no spawn block. One
//     above it sheds its own share: it steps its effort then its model down to
//     the cheapest it has, and rests on the rhythm of what it keeps only once
//     it is already there. A step goes back to its own window to take, with the
//     session's keep share;
//   * never every session at once: as many rest-due sessions as the account's budget
//     pays for, lightest first, keep working (their subagents
//     unheld, their spawns open); none when a session pacing leaves alone runs
//     anyway, or when even the lightest costs more than what is left;
//   * the running subagents of a session stepping its choice are held to the
//     same share (lib/usage/pacing/engine/steps/subagent-steps), written by the leader
//     straight to the session's pacing control file, which the agent's hook
//     reads on every tool call - whichever window the session lives in. A
//     resting session's subagents are not held besides: the rest holds them;
//   * a session shedding NO_SPAWN_SHED or more may not start a subagent;
//   * a resting session is reported with its demand, so it counts toward the
//     level, and nothing more is asked of it;
//   * a session pacing leaves alone (the user continued or skipped it) is
//     reported as exempt: its spend comes off the account's first and only the
//     remainder is levelled among the others (`continued-charge`);
//   * with room again on every session of the account, the lightest
//     stepped-down session climbs back and each subagent's hold eases;
//   * a session nothing paces - its week about to reset or just reset
//     (`week-reset`) - has its subagents' steps lifted at once.
//
// The leader's plan is broadcast; every window takes the session steps that
// are its own. A session stepped by a round is skipped until its window reports
// again, so a report older than the step never steps it twice.

import type {
  RoundPlan,
  SessionReport,
  SubagentSteps,
  WindowReport
} from "@/lib/usage/pacing/engine/round/account-round-messages";
import { subagentKey } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import type { AccountInputs } from "@/lib/usage/pacing/engine/round/plan/account-inputs";
import { easeAccount } from "@/lib/usage/pacing/engine/round/plan/ease";
import { levelAccount } from "@/lib/usage/pacing/engine/round/plan/level";
import { nudgeLargest } from "@/lib/usage/pacing/engine/round/plan/nudge";

/** What the account must shed: the most any of its over-pace sessions asks
 *  for - null while none of them has a measured burn. */
function accountShed(sessions: readonly SessionReport[]) {
  let shed: number | null = null;
  for (const session of sessions) {
    const sessionShed = session.overPace?.shed ?? null;
    const isLargerShed = sessionShed !== null && (shed === null || sessionShed > shed);
    if (isLargerShed) {
      shed = sessionShed;
    }
  }

  return shed;
}

/** One account's sessions and the round's say over them. */
function planAccount(inputs: AccountInputs) {
  // Easing and nudging never concern a session pacing leaves alone.
  const judged = {
    ...inputs,
    sessions: inputs.sessions.filter(session => !session.isExempt)
  };
  const isOverPace = judged.sessions.some(session => session.overPace !== null);
  if (!isOverPace) {
    return easeAccount(judged);
  }

  const shed = accountShed(judged.sessions);
  if (shed === null) {
    return nudgeLargest(judged);
  }

  return levelAccount({
    ...inputs,
    shed
  });
}

/** The round over every fresh window's sessions, account by account, and the
 *  subagent steps it leaves - a subagent no longer reported loses its step. */
export function planRound({
  reports,
  steps,
  steppedAt,
  leader,
  now
}: {
  reports: readonly WindowReport[];
  /** The round's subagent steps so far, by `subagentKey`. */
  steps: SubagentSteps;
  /** When a round last stepped each session. */
  steppedAt: ReadonlyMap<string, number>;
  leader: string;
  now: number;
}) {
  const byAccount = new Map<string, SessionReport[]>();
  const windowLabelBySession = new Map<string, string>();
  for (const report of reports) {
    for (const session of report.sessions) {
      windowLabelBySession.set(session.id, report.label);
      byAccount.set(session.accountKey, [...(byAccount.get(session.accountKey) ?? []), session]);
    }
  }

  const plan: RoundPlan = {
    leader,
    at: now,
    climb: [],
    restore: [],
    steppedAccounts: [],
    throttles: []
  };
  let nextSteps: SubagentSteps = {};
  for (const [accountKey, sessions] of byAccount) {
    const account = planAccount({
      sessions,
      steps,
      steppedAt,
      now
    });
    plan.climb.push(...account.climb);
    plan.restore.push(...account.restore);
    nextSteps = {
      ...nextSteps,
      ...account.steps
    };

    if (account.hasStepped) {
      plan.steppedAccounts.push(accountKey);
    }

    for (const session of sessions) {
      plan.throttles.push({
        sessionId: session.id,
        windowLabel: windowLabelBySession.get(session.id) ?? "",
        name: session.name,
        isBlockingSpawns: account.blocked.has(session.id),
        subagents: session.subagents.flatMap(subagent => {
          const step =
            account.steps[
              subagentKey({
                sessionId: session.id,
                subagentId: subagent.id
              })
            ];
          return step === undefined
            ? []
            : [
                {
                  id: subagent.id,
                  description: subagent.description,
                  step
                }
              ];
        })
      });
    }
  }

  return {
    plan,
    steps: nextSteps
  };
}
