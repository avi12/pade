// One account-wide pacing round over every live session in every PADE window,
// and every subagent those sessions run - pure, so each rule is tested on its
// own (lib/stores/usage/usageAccountRound carries it between the windows).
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
//     same share (lib/usage/pacing/engine/subagent-steps), written by the leader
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

import { SubagentStep } from "@/lib/types/pacing";
import { remainderKeep } from "@/lib/usage/pacing/engine/continued-charge";
import { hasStepLeft, isBetweenRests, lightestToRestore, shedFraction } from "@/lib/usage/pacing/engine/load-shedding";
import {
  easedSubagentStep,
  isBlockingSpawns,
  isHarderStep,
  subagentStepFor
} from "@/lib/usage/pacing/engine/subagent-steps";
import { keepShares } from "@/lib/usage/pacing/engine/water-level";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

/** The channel the windows share the round on (they share an origin). */
export const PACING_CHANNEL = "pade.usage-pacing";

export const SubagentReport = z.object({
  /** The agent's own subagent id, as its hooks report its tool calls. */
  id: NonEmptyText,
  description: z.string().nullable(),
  /** What it spends while unthrottled, on the sessions' scale. */
  load: z.number().nonnegative()
});

const SessionReport = z.object({
  id: NonEmptyText,
  /** The tab's name, for the usage panel's list. */
  name: z.string(),
  accountKey: z.string(),
  command: z.string(),
  conversationId: z.string().nullable(),
  /** When its window measured it. */
  reportedAt: z.number(),
  /** What it spends while unthrottled, its running subagents excluded. */
  load: z.number().nonnegative(),
  /** Resting now: it counts toward the level, and nothing more is asked. */
  isResting: z.boolean(),
  /** Nothing paces it: its week is about to reset or has just done so, and no
   *  other window holds it. Whatever its subagents were held to is lifted. */
  isUnpaced: z.boolean(),
  /** Left alone by pacing: nothing is asked of it, and what it spends comes off
   *  before the others share. */
  isExempt: z.boolean().optional(),
  /** Over pace: what the account must shed (null while unmeasured), what an
   *  effort or model step would save of its own load (0 when it has none),
   *  when its last rest ended, and whether what is left of the window can't
   *  hold one stretch of work. */
  overPace: z
    .object({
      shed: z.number().nullable(),
      effortSaving: z.number().min(0).max(1),
      modelSaving: z.number().min(0).max(1),
      restEndedAt: z.number().nullable(),
      isShortOfStretch: z.boolean()
    })
    .nullable(),
  /** Stepped down, with room to step back up. */
  canStepUp: z.boolean(),
  /** On pace with room to spare. */
  hasRoom: z.boolean(),
  subagents: z.array(SubagentReport)
});
export type SessionReport = z.infer<typeof SessionReport>;

const WindowReport = z.object({
  label: NonEmptyText,
  at: z.number(),
  sessions: z.array(SessionReport)
});
export type WindowReport = z.infer<typeof WindowReport>;

/** The round's subagent steps by `subagentKey` - its memory, kept where every
 *  window reads it, so a new leader takes over where the last one stopped. */
export const SubagentSteps = z.record(z.string(), SubagentStep);
export type SubagentSteps = z.infer<typeof SubagentSteps>;

/** One session's throttle as the round set it, with what the usage panel
 *  names it by. */
const ThrottledSession = z.object({
  sessionId: z.string(),
  /** The window that holds the session, for bringing it forward. */
  windowLabel: z.string(),
  name: z.string(),
  isBlockingSpawns: z.boolean(),
  subagents: z.array(
    z.object({
      id: z.string(),
      description: z.string().nullable(),
      step: SubagentStep
    })
  )
});
export type ThrottledSession = z.infer<typeof ThrottledSession>;

const RoundPlan = z.object({
  leader: z.string(),
  at: z.number(),
  /** Sessions to take their next step, each in its own window, with the share
   *  of its spend each keeps (null while unknown). */
  climb: z.array(
    z.object({
      sessionId: z.string(),
      keep: z.number().min(0).max(1).nullable(),
      /** The exempt sessions leave nothing: rest now, owing no work stretch. */
      isCrowdedOut: z.boolean().optional()
    })
  ),
  /** Stepped-down sessions to step back up. */
  restore: z.array(z.string()),
  /** Accounts a step went to: every window starts their burn rate over. */
  steppedAccounts: z.array(z.string()),
  /** Every reported session, throttled or not - an empty throttle lifts it. */
  throttles: z.array(ThrottledSession)
});
export type RoundPlan = z.infer<typeof RoundPlan>;

export const PacingMessageKind = z.enum(["report", "plan", "gone"]);
const PacingMessage = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal(PacingMessageKind.enum.report),
    report: WindowReport
  }),
  z.object({
    kind: z.literal(PacingMessageKind.enum.plan),
    plan: RoundPlan
  }),
  z.object({
    kind: z.literal(PacingMessageKind.enum.gone),
    label: z.string()
  })
]);
export type PacingMessage = z.infer<typeof PacingMessage>;

/** Another window's message is a trust boundary like any other. */
export function parsePacingMessage(raw: unknown) {
  return PacingMessage.safeParse(raw);
}

const REPORT_LIFETIME_POLLS = 2.5;

/** A window's report counts this long - a couple of its scans - so a window
 *  that closed without a goodbye stops leading and stops being planned for. */
export function reportLifetime(pollMs: number) {
  return REPORT_LIFETIME_POLLS * pollMs;
}

/** The reports still current at `now`. */
export function freshReports({
  reports,
  now,
  lifetimeMs
}: {
  reports: Iterable<WindowReport>;
  now: number;
  lifetimeMs: number;
}) {
  return [...reports].filter(report => now - report.at <= lifetimeMs);
}

/** The window that plans the round: the first label among the reporting ones. */
export function roundLeader(reports: readonly Pick<WindowReport, "label">[]) {
  return reports.map(report => report.label).toSorted()[0] ?? null;
}

/** How the round keys one subagent: its session and its own id. */
export function subagentKey({ sessionId, subagentId }: { sessionId: string; subagentId: string }) {
  return `${sessionId}/${subagentId}`;
}

/** What a round has of one account's sessions. */
interface AccountInputs {
  sessions: readonly SessionReport[];
  steps: SubagentSteps;
  /** When a round last stepped each session. */
  steppedAt: ReadonlyMap<string, number>;
  now: number;
}

/** What the round decided for one account. */
interface AccountPlan {
  climb: RoundPlan["climb"];
  restore: string[];
  steps: SubagentSteps;
  /** The sessions that may start no subagent. */
  blocked: ReadonlySet<string>;
  hasStepped: boolean;
}

/** Every running subagent of an account's sessions, under its round key. */
function subagentsOf(sessions: readonly SessionReport[]) {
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
function totalLoad(session: SessionReport) {
  let total = session.load;
  for (const subagent of session.subagents) {
    total += subagent.load;
  }

  return total;
}

function loadOfAll(sessions: readonly SessionReport[]) {
  let total = 0;
  for (const session of sessions) {
    total += totalLoad(session);
  }

  return total;
}

/** The steps `stepOf` leaves each of the sessions' running subagents. */
function stepsOf({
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

/** An account on pace: once every session working on it has room, each hold
 *  eases and the lightest stepped-down session climbs back. */
function easeAccount({ sessions, steps }: AccountInputs) {
  const hasRoom = sessions.every(session => session.hasRoom || session.isResting);
  const restoring = lightestToRestore(
    sessions
      .filter(session => session.canStepUp)
      .map(session => ({
        id: session.id,
        load: totalLoad(session)
      }))
  );
  return {
    climb: [],
    restore: restoring === null ? [] : [restoring],
    steps: stepsOf({
      sessions: sessions.filter(session => !session.isUnpaced),
      steps,
      stepOf: current => (current === undefined || !hasRoom ? current : easedSubagentStep(current))
    }),
    blocked: new Set<string>(),
    hasStepped: restoring !== null
  } satisfies AccountPlan;
}

/** Whether the session was stepped after its window measured it. */
function isStaleAfterStep({ session, steppedAt }: { session: SessionReport; steppedAt: AccountInputs["steppedAt"] }) {
  return (steppedAt.get(session.id) ?? 0) > session.reportedAt;
}

/** One session's part of an over-pace round, by the share it keeps: whether it
 *  climbs, the steps its subagents run under, and whether it may spawn. */
function paceSession({
  session,
  keep,
  steps,
  steppedAt,
  now,
  isCrowdedOut
}: Omit<AccountInputs, "sessions"> & {
  session: SessionReport;
  keep: number;
  isCrowdedOut: boolean;
}) {
  const shed = shedFraction(keep) ?? 0;
  const { overPace } = session;
  // An effort or model step while it still has one, else it rests. A session
  // its window didn't judge over pace takes neither, and is reached through its
  // subagents.
  const isResting = overPace !== null && !hasStepLeft(overPace);
  const isWaitingToRest =
    isResting &&
    !isCrowdedOut &&
    !overPace.isShortOfStretch &&
    isBetweenRests({
      restEndedAt: overPace.restEndedAt,
      keep,
      now
    });
  const isStale = isStaleAfterStep({
    session,
    steppedAt
  });
  const isClimbing = shed > 0 && overPace !== null && !isStale && !isWaitingToRest;
  return {
    isClimbing,
    isRestDue: isClimbing && isResting,
    // A rest holds the subagents itself: holding them besides would slow them
    // twice over.
    steps: stepsOf({
      sessions: [session],
      steps,
      stepOf: current =>
        subagentStepFor({
          current,
          shed: isResting ? 0 : shed
        })
    }),
    isBlockingSpawns: isBlockingSpawns(shed)
  };
}

/** The sessions to leave running when they would otherwise rest: what the
 *  account may spend, less what the sessions still working spend at their keep
 *  share, buys rest-due sessions lightest first, each at its whole load, while
 *  one more still fits. Nothing is kept when a session pacing leaves alone runs
 *  anyway, or when even the lightest costs more than what is left. */
function sessionsKeptRunning({
  judged,
  hasExempt,
  budget
}: {
  judged: readonly {
    session: SessionReport;
    keep: number;
    paced: {
      isRestDue: boolean;
    };
  }[];
  hasExempt: boolean;
  budget: number;
}) {
  const kept = new Set<string>();
  if (hasExempt) {
    return kept;
  }

  let remaining = budget;
  for (const { session, keep, paced } of judged) {
    if (!paced.isRestDue) {
      remaining -= totalLoad(session) * keep;
    }
  }

  const dueLightestFirst = judged
    .filter(({ paced }) => paced.isRestDue)
    .toSorted((first, second) => totalLoad(first.session) - totalLoad(second.session));
  for (const { session } of dueLightestFirst) {
    const load = totalLoad(session);
    const isAffordable = load <= remaining;
    if (!isAffordable) {
      break;
    }

    kept.add(session.id);
    remaining -= load;
  }

  return kept;
}

/** An account over pace: every session may spend up to the same level, and each
 *  one above it is slowed by its own share. */
function levelAccount({ shed, ...inputs }: AccountInputs & { shed: number }) {
  const { steps } = inputs;
  const sessions = inputs.sessions.filter(session => !session.isExempt);
  const { keep: share, isCrowdedOut } = remainderKeep({
    shed,
    exemptLoad: loadOfAll(inputs.sessions.filter(session => session.isExempt)),
    otherLoad: loadOfAll(sessions)
  });
  const keeps = keepShares({
    loads: sessions.map(session => totalLoad(session)),
    keep: share
  });
  const judgedSessions: {
    session: SessionReport;
    keep: number;
    paced: ReturnType<typeof paceSession>;
  }[] = [];
  for (const [i, session] of sessions.entries()) {
    if (session.isResting) {
      continue;
    }

    const keep = keeps[i] ?? 1;
    judgedSessions.push({
      session,
      keep,
      paced: paceSession({
        ...inputs,
        session,
        keep,
        isCrowdedOut
      })
    });
  }

  const keptRunning = sessionsKeptRunning({
    judged: judgedSessions,
    hasExempt: sessions.length < inputs.sessions.length,
    budget: share * loadOfAll(sessions)
  });
  const climb: RoundPlan["climb"] = [];
  const blocked = new Set<string>();
  let nextSteps: SubagentSteps = {};
  for (const { session, keep, paced } of judgedSessions) {
    nextSteps = {
      ...nextSteps,
      ...paced.steps
    };

    const isKept = keptRunning.has(session.id);
    if (paced.isClimbing && !isKept) {
      climb.push({
        sessionId: session.id,
        keep,
        ...(isCrowdedOut && {
          isCrowdedOut
        })
      });
    }

    if (paced.isBlockingSpawns && !isKept) {
      blocked.add(session.id);
    }
  }

  const hasHarderHold = Object.entries(nextSteps).some(([key, next]) =>
    isHarderStep({
      current: steps[key],
      next
    })
  );
  return {
    climb,
    restore: [],
    steps: nextSteps,
    blocked,
    hasStepped: climb.length > 0 || hasHarderHold
  } satisfies AccountPlan;
}

/** The session with the largest load a round can still step. */
function largestSteppable({ sessions, steppedAt }: AccountInputs) {
  let largest: SessionReport | undefined;
  for (const session of sessions) {
    const isSteppable =
      session.overPace !== null &&
      !isStaleAfterStep({
        session,
        steppedAt
      });
    const isLarger = largest === undefined || totalLoad(session) > totalLoad(largest);
    if (isSteppable && isLarger) {
      largest = session;
    }
  }

  return largest;
}

/** The shed is unknown: the gentlest move that still acts, on the largest load
 *  only - its own step if it has one, else the shortest hold on its largest
 *  unheld subagent, else its next step. */
function nudgeLargest(inputs: AccountInputs) {
  const kept = stepsOf({
    sessions: inputs.sessions,
    steps: inputs.steps,
    stepOf: current => current
  });
  const idle: AccountPlan = {
    climb: [],
    restore: [],
    steps: kept,
    blocked: new Set(),
    hasStepped: false
  };
  const largest = largestSteppable(inputs);
  const overPace = largest?.overPace ?? null;
  if (largest === undefined || overPace === null) {
    return idle;
  }

  const hasOwnStep = hasStepLeft(overPace);
  const unheld = subagentsOf([largest])
    .filter(subagent => inputs.steps[subagent.key] === undefined)
    .toSorted((first, second) => second.load - first.load)
    .at(0);
  const hold = subagentStepFor({
    current: undefined,
    shed: null
  });
  if (!hasOwnStep && unheld !== undefined && hold !== undefined) {
    return {
      ...idle,
      steps: {
        ...kept,
        [unheld.key]: hold
      },
      hasStepped: true
    };
  }

  return {
    ...idle,
    climb: [
      {
        sessionId: largest.id,
        keep: null
      }
    ],
    hasStepped: true
  };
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

/** Whether a throttle asks anything of its session. */
export function isThrottling(throttle: Pick<ThrottledSession, "isBlockingSpawns" | "subagents">) {
  return throttle.isBlockingSpawns || throttle.subagents.length > 0;
}

/** A throttle as the session's control file holds it. */
export function controlThrottle(throttle: Pick<ThrottledSession, "isBlockingSpawns" | "subagents">) {
  return {
    isBlockingSpawns: throttle.isBlockingSpawns,
    subagents: Object.fromEntries(throttle.subagents.map(subagent => [subagent.id, subagent.step]))
  };
}
