// Usage pacing: an account spending faster than what is left of its window lasts
// is slowed - steadily, a little at a time, so it never sits locked out for hours
// at the end of the window. The formula - the share of its spend each window
// lets the account keep, with a burst allowance that usage deltas drain - is
// lib/usage/pacing/engine/usage-pace; the one switch and the built-in way of
// pacing are lib/usage/pacing/engine/pacing-policy. This module measures each
// account's burn rate from its readings while its agents work, projects it onto
// what the sessions run now, and climbs the steps one at a time while an agent
// stays too fast, each agent against its own account:
//
//   effort - one effort level down (lib/stores/usage/usageAdapt), repeated to the
//            bottom of its ladder before the next step;
//   model  - a cheaper model;
//   rest   - a short rest, sized so stretches of work and rest average out to the
//            account's keep share, then "continue";
//   stop   - with not even the slowest rhythm fitting, stop at its next safe point
//            until there is room, then continue on its own.
//
// A stop or rest costs no turn when the agent is already idle: the pause
// request is typed only into running work, and "continue" only into work that
// pacing stopped.
//
// A rest an agent's hook can hold through pauses, never kills: the hook holds
// each tool call of the session and its subagents until the rest ends
// (lib/usage/pacing/session-control/rest-hold), so no key is pressed and no "continue" typed.
// A session whose hook ignores the rest (it predates the hold) falls back to
// the stop.
//
// Every step undoes itself as room comes back, and all of it reverts as the
// window resets. A window whose pace lasts to its reset, close to it, holds no one
// (lib/usage/pacing/engine/week-reset). The user can override any agent from its tab badge
// (`easePacing`, `skipPacing`, `resumePacing`): ease one step, leave it alone for
// the rest of its window, or resume a stopped one now. A prompt sent to a held
// agent - the user's Enter, or a PADE handoff request - wins the same way
// (`takeOverPacing`) the moment it is sent: that turn keeps the slower setup
// but nothing refuses its tool calls or its subagents' until it goes quiet. Pauses are remembered per window, so
// a reload keeps them. The app shell supplies sessions and settings through
// `PacingHost` and drives the scan from a component `$effect`.
//
// An account's slowdown is one decision over every live session in every
// window and each subagent they run (lib/stores/usage/usageAccountRound): this
// window reports what its working and resting sessions demand
// (lib/stores/usage/pacingLoads), the round's leader gives every session the
// same level to spend up to, and this window takes the steps that fall to its
// own sessions, each by the share that session keeps. Running subagents are
// held, wrapped up and kept from spawning through the session's pacing control
// (lib/stores/usage/pacingControl), which the agent's hook reads on every tool
// call; a stop is written there too, so it lands mid-turn, not only at its end.

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { interruptKeys } from "@/lib/agent/interrupt-keys";
import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import { windowLabel } from "@/lib/ipc/platform";
import { cheaperModelChoice, lowerEffortChoice } from "@/lib/model/model-cost";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { agentReportsBusy, backgroundAgentCount } from "@/lib/stores/agent/agentActivity.svelte";
import { sessionModel } from "@/lib/stores/agent/context.svelte";
import { modelOptions } from "@/lib/stores/model/modelOptions.svelte";
import { isModelSwitchApplying } from "@/lib/stores/model/modelSwitch.svelte";
import { sessionLabel } from "@/lib/stores/session/sessionLabels.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { latestAccount } from "@/lib/stores/usage/accountReadings.svelte";
import {
  clearOvershoots,
  forgetContinuedRun,
  forgetLeftAlone,
  isRunTheirs,
  isShieldedNow,
  judgeRun,
  judgeShield,
  noteOvershoot,
  noteSessionPrompt,
  refreshUserAway,
  startContinuedRun
} from "@/lib/stores/usage/continuedRuns.svelte";
import {
  isRestWritten,
  NO_THROTTLE,
  setRestPart,
  setStopPart,
  setThrottlePart,
  throttledSessions
} from "@/lib/stores/usage/pacingControl.svelte";
import type { ControlTarget } from "@/lib/stores/usage/pacingControl.svelte";
import {
  forgetTerminalStop,
  hasRunningSubagents,
  interruptTurn,
  stopThroughTerminal,
  takeStoppedSubagents
} from "@/lib/stores/usage/pacingInterrupt.svelte";
import { createPacingLoads, forgetLoads, noteRestEnded } from "@/lib/stores/usage/pacingLoads.svelte";
import { markJudged, recordObserved, sendPacingReport } from "@/lib/stores/usage/pacingReport.svelte";
import { judgeBoostFit } from "@/lib/stores/usage/presence.svelte";
import { carryOnAfterSpawnRefusals } from "@/lib/stores/usage/spawnRefusal.svelte";
import { createAccountRound } from "@/lib/stores/usage/usageAccountRound.svelte";
import { adaptedChoice, adaptedSteps, createUsageAdapter } from "@/lib/stores/usage/usageAdapt.svelte";
import type { AdaptHost } from "@/lib/stores/usage/usageAdapt.svelte";
import { hasUsageLimit, readAccount } from "@/lib/stores/usage/usageResume.svelte";
import { SessionStatus } from "@/lib/types/agent";
import type { AgentSession } from "@/lib/types/agent";
import { PacedWindowKind, PacingStep } from "@/lib/types/pacing";
import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { isThrottling } from "@/lib/usage/pacing/engine/account-round";
import type { RoundPlan } from "@/lib/usage/pacing/engine/account-round";
import { continuedOvershoot, isNothingLeft } from "@/lib/usage/pacing/engine/continued-charge";
import {
  costWeight,
  coversShed,
  isBetweenRests,
  lightestToRestore,
  shedFraction
} from "@/lib/usage/pacing/engine/load-shedding";
import { MILLISECONDS_PER_MINUTE, PACING_STEP_ORDER, spokenTime } from "@/lib/usage/pacing/engine/pacing-policy";
import {
  assessPace,
  burnRate,
  dailyRate,
  hasRoomToSpare,
  isOutOfRoom,
  isShortOfStretch,
  lastPacedReset,
  MINIMUM_RATE_SPAN_MS,
  paceForecasts,
  pastTargetRate,
  projectedRate,
  RATE_HISTORY_MS,
  slowRestUntil,
  windowName,
  withDailyReading
} from "@/lib/usage/pacing/engine/usage-pace";
import type { PaceForecast, RateOf, UsageSample } from "@/lib/usage/pacing/engine/usage-pace";
import { fitsToReset, isSinceWeekStarted, samplesOfWeek } from "@/lib/usage/pacing/engine/week-reset";
import { totalDemand } from "@/lib/usage/pacing/session-control/demand";
import { canHoldRest, heldRestUntil, pauseMethod, PauseMethod } from "@/lib/usage/pacing/session-control/rest-hold";
import { pauseRequest, resumeRequest } from "@/lib/usage/pacing/session-control/resume-request";
import { ObservedKind, PacePhase } from "@/lib/usage/pacing/shadow-report/pacing-report";
import { paceFactsOf } from "@/lib/usage/pacing/shadow-report/report-facts";
import { afterDelay } from "@/lib/util/async/delay";
import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { formatPercent } from "@/lib/util/format";
import { z } from "@/lib/zod";

/** How often working and paused sessions are checked against their account. The
 *  backend caches that read for ~3 minutes, so the endpoint is never hit faster. */
const POLL_MS = 60_000;
/** How far one scan moves a running average toward its newest value - a
 *  session's working share, an account's burn per unit of load - so the
 *  average spans about the burn rate's own history. */
const RECENT_SMOOTHING = POLL_MS / RATE_HISTORY_MS;
/** How long an account waits after letting one paused session go before the
 *  next - long enough for its usage to show what the first one spends. */
const RELEASE_SPACING_MS = MINIMUM_RATE_SPAN_MS;
const MINUTES = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "minute",
  unitDisplay: "long"
});
/** How many of a session's pacing actions its badge keeps. */
const HISTORY_LENGTH = 6;
/** How long "Skip this window" holds when no window's reset is known. */
const SKIP_FALLBACK_MS = 60 * MILLISECONDS_PER_MINUTE;
/** How long "Ease one step" holds: the eased session takes no new step for
 *  this long, so the next round doesn't undo the user's call at once. */
const EASE_HOLD_MS = 30 * MILLISECONDS_PER_MINUTE;
/** The steps that change what the agent runs rather than when it runs. */
const MODEL_STEPS: ReadonlySet<PacingStep> = new Set([PacingStep.enum.effort, PacingStep.enum.model]);

type PaceBinding = NonNullable<ReturnType<typeof assessPace>>;

/** Whether a rest is the step to take: the rest step, while some rhythm still
 *  fits what is left - short rests between stretches of work (`workRhythm`).
 *  When none does (`isOutOfRoom`), a stop takes over. */
function shouldRest({ step, binding }: { step: PacingStep; binding: PaceBinding }) {
  return (
    step === PacingStep.enum.rest &&
    !isOutOfRoom({
      ...binding,
      now: Date.now()
    })
  );
}

/** How a session's history names an effort or model step. */
const STEP_HISTORY_TEXT: Partial<Record<PacingStep, string>> = {
  [PacingStep.enum.effort]: "effort turned down",
  [PacingStep.enum.model]: "moved to a cheaper model"
};

/** One paused session, as remembered across a reload of its window. */
const PaceState = z.object({
  phase: PacePhase,
  windowKind: PacedWindowKind,
  utilization: z.number(),
  /** When PADE asked the session to stop. */
  pausedAt: z.number(),
  /** When its runway reaches the reset again. */
  readyAt: z.number(),
  /** When its window resets and it continues on its own. */
  continueAt: z.number(),
  /** Pacing stopped work the agent was running, so it is told to continue
   *  afterwards. An agent that was already idle is only held - a "continue"
   *  would start a turn nobody asked for. */
  hasStoppedWork: z.boolean().default(true),
  /** Each holding window's burn rate when it last held the session, by window
   *  key - a paused session burns nothing, so its readiness is judged against
   *  the pace it was working at. */
  rates: z.record(z.string(), z.number()).default({}),
  /** A resting session's rest ends here and it continues on its own; null for
   *  a stopped one. Planned when PADE asks it to stop, and set again from
   *  `restMs` once it has - its step can outlast the whole rest. */
  restUntil: z.number().nullable().default(null),
  /** How long a resting session rests, counted from when it actually stops. */
  restMs: z.number().nullable().default(null),
  /** The rest is held, not stopped: the agent's hook holds each tool call until
   *  `restUntil`, so the session stays "working" while blocked inside one and
   *  nothing is stopped or continued. */
  isHeld: z.boolean().default(false),
  /** Pacing ended the main turn, so it is owed a carry-on afterwards. */
  isInterrupted: z.boolean().default(false)
});
type PaceState = z.infer<typeof PaceState>;

const PacedSessions = z.record(z.string(), PaceState);

/** Keyed by window label, like the session snapshot, so a window rebuilt after
 *  a crash finds the pauses of the sessions it re-attaches. */
function pacingStorageKey() {
  return `pade.usage-pacing:${windowLabel()}`;
}

const paced = new SvelteMap<string, PaceState>();
/** Why each held session is held: the window that holds it - named, so how
 *  much of it is used is read live (`liveVerdict`) - and its numbers. */
const verdicts = new SvelteMap<
  string,
  {
    windowKind: PacedWindowKind;
    windowKey: string;
    agentId: string;
    readyAt: number;
    resetAt: number;
  }
>();
/** What pacing did to each session, newest last. */
const histories = new SvelteMap<
  string,
  {
    at: number;
    text: string;
  }[]
>();
/** Sessions the user told pacing to leave alone, and until when. */
const skippedUntil = new SvelteMap<string, number>();
/** Each agent's account forecast per window, for the Config panel's live lines. */
const forecasts = new SvelteMap<string, Partial<Record<PacedWindowKind, PaceForecast>>>();
/** The live loop's sessions, for the count of those pacing slows. */
let sessionIdsSource: (() => string[]) | null = null;
/** When each session's last rest (or stop) ended. */
const restEndedAt = new SvelteMap<string, number>();

/** The account each session bills, as last read - so an override can start its
 *  burn rate over. */
const accountKeys = new SvelteMap<string, string>();
/** Recent working readings per account window, for its burn rate. An account is
 *  shared by every agent billing it, so their work adds up in one history. */
const samples = new SvelteMap<string, UsageSample[]>();

/** The readings, kept across a reload of the window like its pauses - a burn
 *  rate takes ten minutes of work to measure, and a reload must not restart it. */
const StoredSamples = z.record(
  z.string(),
  z.array(
    z.object({
      at: z.number(),
      utilization: z.number(),
      resetsAt: z.string().nullish()
    })
  )
);

/** About a day of readings per account window, one an hour, for the weekly
 *  forecast's spend over the last day - kept apart from `samples`, which a
 *  pacing step restarts. */
const dailyReadings = new SvelteMap<string, UsageSample[]>();

function samplesStorageKey() {
  return `pade.usage-pacing-samples:${windowLabel()}`;
}

function dailyReadingsStorageKey() {
  return `pade.usage-pacing-daily:${windowLabel()}`;
}

function rememberSamples() {
  writeStoredJson({
    key: samplesStorageKey(),
    value: Object.fromEntries(samples)
  });
  writeStoredJson({
    key: dailyReadingsStorageKey(),
    value: Object.fromEntries(dailyReadings)
  });
}

function remember() {
  writeStoredJson({
    key: pacingStorageKey(),
    value: Object.fromEntries(paced)
  });
}

/** Whether what is left of one of an account's windows of a kind lasts to its
 *  reset at its pace. */
function isAnyFitting({
  account,
  kind,
  now,
  rateOf
}: {
  account: AccountUsage | null;
  kind: PacedWindowKind;
  now: number;
  rateOf: RateOf;
}) {
  return (
    account?.windows.some(
      window =>
        window.kind === kind &&
        fitsToReset({
          window,
          rate: rateOf(window),
          now
        })
    ) ?? false
  );
}

function setPace({ id, state }: { id: string; state: PaceState }) {
  paced.set(id, state);
  remember();
}

function forgetPace(id: string) {
  const state = paced.get(id);
  if (state === undefined) {
    return;
  }

  // One the user took over has been working since, and was noted then.
  if (state.phase !== PacePhase.enum.overridden) {
    noteRestEnded({
      id,
      from: state.pausedAt
    });
  }

  paced.delete(id);
  remember();
}

/** When the rest or stop pacing holds a session in began, null when none. */
function restingSince(id: string) {
  const state = paced.get(id);
  const isHeldByPacing = state !== undefined && state.phase !== PacePhase.enum.overridden;
  return isHeldByPacing ? state.pausedAt : null;
}

/** Whether pacing has a session resting - not stopped for a spent window. */
function isResting(id: string) {
  return restingSince(id) !== null && paced.get(id)?.restUntil !== null;
}

function record({ id, text }: { id: string; text: string }) {
  const history = [
    ...(histories.get(id) ?? []),
    {
      at: Date.now(),
      text
    }
  ];
  histories.set(id, history.slice(-HISTORY_LENGTH));
}

registerSessionState({
  key: SessionStateKey.enum.usagePacing,
  state: {
    forget(id) {
      forgetPace(id);
      forgetTerminalStop(id);
      verdicts.delete(id);
      histories.delete(id);
      skippedUntil.delete(id);
      forgetLeftAlone(id);
      restEndedAt.delete(id);
      forgetLoads(id);
      accountKeys.delete(id);
    }
  }
});

function sampleKey({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
  return `${accountKey}:${window.key}`;
}

function recordSamples({ accountKey, account, now }: { accountKey: string; account: AccountUsage; now: number }) {
  for (const window of account.windows) {
    const key = sampleKey({
      accountKey,
      window
    });
    const reading = {
      at: now,
      utilization: window.utilization,
      resetsAt: window.resetsAt
    };
    samples.set(key, [...(samples.get(key) ?? []).filter(sample => sample.at >= now - RATE_HISTORY_MS), reading]);
    dailyReadings.set(
      key,
      withDailyReading({
        readings: dailyReadings.get(key) ?? [],
        reading
      })
    );
  }

  rememberSamples();
}

/** Start an account's burn rate over - after a step or an override, the old
 *  pace no longer says anything about the new one. */
function forgetSamples(accountKey: string | undefined) {
  if (accountKey === undefined) {
    return;
  }

  for (const key of samples.keys()) {
    if (key.startsWith(`${accountKey}:`)) {
      samples.delete(key);
    }
  }

  rememberSamples();
}

function liveRate({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
  return burnRate(
    samplesOfWeek({
      samples:
        samples.get(
          sampleKey({
            accountKey,
            window
          })
        ) ?? [],
      window
    })
  );
}

/** Asked to rest but still finishing its step - its rest hasn't begun, so it
 *  has no end yet. */
/** Whether pacing's stop must hold mid-turn: the session was asked to stop or
 *  rest and is still finishing - every tool call of it and its subagents is
 *  refused until it has. Stopped, it is idle, and a turn it starts after is the
 *  user's own; one the user took over is theirs. */
export function isStoppingMidTurn(state: Pick<PaceState, "phase"> | undefined) {
  return state?.phase === PacePhase.enum.pausing;
}

function isRestPending(state: Pick<PaceState, "phase" | "restMs">) {
  return state.phase === PacePhase.enum.pausing && state.restMs !== null;
}

/** Where a held session moves: one that just stopped starts its rest now - not
 *  when PADE asked, since the step it finished may have outlasted the whole
 *  rest - and one the user restarted is taken over. */
function heldPhase({
  state,
  isWorkingNow
}: {
  state: Pick<PaceState, "phase" | "restUntil" | "restMs">;
  isWorkingNow: boolean;
}) {
  const unchanged = {
    phase: state.phase,
    restUntil: state.restUntil
  };
  const isPausing = state.phase === PacePhase.enum.pausing;
  if (isPausing && isWorkingNow) {
    return unchanged;
  }

  if (isPausing) {
    return {
      phase: PacePhase.enum.paused,
      restUntil: state.restMs === null ? state.restUntil : Date.now() + state.restMs
    };
  }

  if (isWorkingNow) {
    return {
      ...unchanged,
      phase: PacePhase.enum.overridden
    };
  }

  return unchanged;
}

/** When a paused session continues on its own - its rest's end, or the moment
 *  it has room - or null while it is still finishing its step and its rest
 *  hasn't begun. */
function continueTime(state: Pick<PaceState, "phase" | "readyAt" | "restUntil" | "restMs">) {
  if (isRestPending(state)) {
    return null;
  }

  return state.restUntil ?? state.readyAt;
}

/** The status line for a stopped or resting session. */
export function pacingNote({
  agent,
  state,
  now
}: {
  agent: string;
  state: Pick<PaceState, "phase" | "windowKind" | "utilization" | "pausedAt" | "readyAt" | "restUntil" | "restMs"> &
    Partial<Pick<PaceState, "isHeld" | "continueAt">>;
  now: number;
}) {
  const usage = `${windowName(state.windowKind)} usage (${formatPercent(state.utilization)})`;
  if (state.isHeld === true) {
    const until = spokenTime({
      time: state.restUntil ?? state.continueAt ?? state.readyAt,
      now
    });
    return `${agent} is paused until ${until} to slow its ${usage}. Its subagents are held and use nothing; it carries on by itself`;
  }

  if (state.restUntil !== null) {
    return restNote({
      agent,
      state,
      usage,
      now
    });
  }

  return stopNote({
    agent,
    state,
    usage,
    now
  });
}

function restNote({
  agent,
  state,
  usage,
  now
}: {
  agent: string;
  state: Pick<PaceState, "phase" | "restUntil" | "restMs">;
  usage: string;
  now: number;
}) {
  if (isRestPending(state)) {
    const restMs = state.restMs ?? 0;
    const minutes = Math.max(1, Math.round(restMs / MILLISECONDS_PER_MINUTE));
    const earliestEnd = spokenTime({
      time: now + restMs,
      now
    });
    return `${agent} is finishing its step, then rests for ${MINUTES.format(minutes)} (until ${earliestEnd} at the earliest) to slow its ${usage}`;
  }

  return `${agent} is resting until ${spokenTime({
    time: state.restUntil ?? now,
    now
  })} to slow its ${usage}`;
}

function stopNote({
  agent,
  state,
  usage,
  now
}: {
  agent: string;
  state: Pick<PaceState, "pausedAt" | "readyAt">;
  usage: string;
  now: number;
}) {
  const pausedAt = spokenTime({
    time: state.pausedAt,
    now
  });
  const continuesAt = spokenTime({
    time: state.readyAt,
    now
  });
  return `${agent} paused at ${pausedAt} to pace its ${usage} - continues on its own around ${continuesAt}`;
}

/** The steps pacing has active on a session right now, in climbing order. */
function activeSteps(id: string) {
  const taken: PacingStep[] = adaptedSteps(id);
  const state = paced.get(id);
  if (state !== undefined && state.phase !== PacePhase.enum.overridden) {
    taken.push(state.restUntil === null ? PacingStep.enum.stop : PacingStep.enum.rest);
  }

  return PACING_STEP_ORDER.filter(step => taken.includes(step));
}

/** How many of this window's sessions pacing is slowing right now (reactive),
 *  for the Config panel's live line. */
export function slowedSessionCount() {
  let count = 0;
  for (const id of sessionIdsSource?.() ?? []) {
    if (activeSteps(id).length > 0) {
      count += 1;
    }
  }

  return count;
}

/** Why a session is held, with its window as the newest reading has it - the
 *  same numbers the usage meter shows. A weekly window's back-on-pace time
 *  follows that reading too. Null when nothing holds it, or its window is no
 *  longer read. */
function liveVerdict(id: string) {
  const verdict = verdicts.get(id);
  if (verdict === undefined) {
    return null;
  }

  const window = latestAccount(verdict.agentId)?.windows.find(each => each.key === verdict.windowKey);
  if (window === undefined) {
    return null;
  }

  return {
    ...verdict,
    utilization: window.utilization
  };
}

/** What the account-wide round asks of a session's subagents now - held tool
 *  calls, wrapping up, or no new ones - or null while it asks nothing. */
function sessionThrottle(id: string) {
  return throttledSessions().find(throttle => throttle.sessionId === id && isThrottling(throttle)) ?? null;
}

/** Everything a session's pacing badge shows (reactive): which steps are
 *  active, what its subagents are held to, why, what it runs now, when it
 *  reverts, and what pacing did. Null when pacing isn't touching the session -
 *  a session whose subagents alone are held still shows, so its badge offers
 *  the way out. */
export function pacingStatus(id: string) {
  const steps = activeSteps(id);
  const throttle = sessionThrottle(id);
  const isUntouched = steps.length === 0 && throttle === null;
  if (isUntouched) {
    return null;
  }

  const state = paced.get(id);
  const hasRestEnd = state !== undefined && !isRestPending(state);
  return {
    steps,
    throttle,
    verdict: liveVerdict(id),
    isStopped: state !== undefined,
    /** Waiting at the agent's hook, which its own screen shows as working. */
    isHeld: state?.isHeld === true,
    /** When a paused session continues on its own. */
    continuesAt: state === undefined ? null : continueTime(state),
    restUntil: hasRestEnd ? state.restUntil : null,
    revertsAt: state?.continueAt ?? null,
    history: histories.get(id) ?? []
  };
}

/** One window's forecast for an agent's account, for the Config panel - null
 *  until pacing has read that account (reactive). */
export function agentForecast({ agentId, kind }: { agentId: string; kind: PacedWindowKind }) {
  return forecasts.get(agentId)?.[kind] ?? null;
}

/** The overrides a badge offers, wired to the live pacing loop. */
let controller: {
  ease: (id: string) => Promise<void>;
  skip: (id: string) => Promise<void>;
  resume: (id: string) => Promise<void>;
  takeOver: (id: string) => Promise<void>;
} | null = null;

/** Undo pacing's latest step on a session. */
export async function easePacing(id: string) {
  await controller?.ease(id);
}

/** Leave a session alone for the rest of its window, undoing every step. */
export async function skipPacing(id: string) {
  await controller?.skip(id);
}

/** Continue a stopped or resting session now. */
export async function resumePacing(id: string) {
  await controller?.resume(id);
}

/** A prompt was submitted in a session - by the user, or by a PADE flow such
 *  as a handoff: whatever pacing holds on it gives way to that turn, which
 *  keeps its slower model and effort. */
export async function takeOverPacing(id: string) {
  await controller?.takeOver(id);
}

/** What the app shell provides: the switch, read per scan so turning it off
 *  applies without a restart, and the model switch stepping rides on. */
export interface PacingHost extends AdaptHost {
  sessions: () => AgentSession[];
  /** Whether pacing runs (prefs.usagePacing). */
  isOn: () => boolean;
  /** Whether the auto-handoff flow owns the session right now. */
  isHandingOff: (id: string) => boolean;
}

/** The pacing loop, scoped to one app shell. The shell calls `check()` from a
 *  `$effect` and `dispose()` on destroy, and shows `pauses` while sessions wait. */
export function createUsagePacing(host: PacingHost) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isDisposed = false;
  const adapter = createUsageAdapter(host);
  // An account's slowdown is one decision over every window's sessions and
  // their subagents: this window reports its own each scan, and takes the steps
  // the round's leader hands back to it (`takePlan`).
  const round = createAccountRound({
    pollMs: POLL_MS,
    onPlan: takePlan
  });
  /** This window's latest judgement of each working session, for the steps a
   *  round hands back after the scan that judged it. */
  const assessed = new SvelteMap<string, WorkingAssessment>();
  /** What each session spends now and would spend unthrottled. */
  /** Sessions whose subagents work while their own turn waits, as of this scan. */
  const delegating = new SvelteSet<string>();
  const loads = createPacingLoads({
    isWorking: isSpending,
    restingSince
  });
  /** The sessions whose control says they are being stopped. */
  const stopping = new SvelteMap<string, ControlTarget>();
  /** The sessions whose control says they are resting, their tool calls held. */
  const resting = new SvelteMap<string, ControlTarget>();
  /** Paused sessions a scan found back on pace, by account - only one of each
   *  account's is let go (`releaseOnePerAccount`). */
  const releasable = new SvelteMap<string, AgentSession[]>();
  /** When each account last let a paused session go. */
  const lastReleaseAt = new SvelteMap<string, number>();
  /** Each account window's measured burn and working load, both running
   *  averages - their ratio turns the load sessions run now into a pace
   *  (`projectedRate`). Averaged apart, not as one ratio per scan: a scan that
   *  catches the load near zero would make that ratio explode, and the running
   *  average would carry the spike for hours. */
  const calibrations = new SvelteMap<
    string,
    {
      burn: number;
      load: number;
      reading: UsageSample;
    }
  >();
  /** Each account's weekly reset as last read, and the accounts whose week
   *  rolled over this scan - nothing of the old week holds them. */
  const weeks = new SvelteMap<string, UsageSample>();
  const rolledOver = new SvelteSet<string>();

  function noteWeek({ accountKey, account, now }: { accountKey: string; account: AccountUsage; now: number }) {
    const window = account.windows.find(each => each.kind === PacedWindowKind.enum.weekly);
    if (window === undefined) {
      return;
    }

    const previous = weeks.get(accountKey);
    const isNewWeek =
      previous !== undefined &&
      samplesOfWeek({
        samples: [previous],
        window
      }).length === 0;
    if (isNewWeek) {
      rolledOver.add(accountKey);
    }

    weeks.set(accountKey, {
      at: now,
      utilization: window.utilization,
      resetsAt: window.resetsAt
    });
  }
  /** When each account last took a step - its pace is measured again before
   *  the next one. */
  const steppedAt = new SvelteMap<string, number>();

  // What this window's working sessions on an account spend now, by load.
  function accountLoad(accountKey: string) {
    let load = 0;
    for (const session of host.sessions()) {
      const isWorkingOnAccount = accountKeys.get(session.id) === accountKey && isSpending(session.id);
      if (isWorkingOnAccount) {
        load += loads.loadOf(session);
      }
    }

    return load;
  }

  // Fold an account window's measured burn and load into their running
  // averages, once per scan, so a session that just started on a dear model
  // raises the projected pace at once without lowering the calibration.
  function calibrate({ accountKey, account }: { accountKey: string; account: AccountUsage }) {
    const load = accountLoad(accountKey);
    for (const window of account.windows) {
      const measured = liveRate({
        accountKey,
        window
      });
      const isCalibratable = measured !== null && load > 0;
      if (!isCalibratable) {
        continue;
      }

      const key = sampleKey({
        accountKey,
        window
      });
      const previous = calibrationOf({
        key,
        window
      }) ?? {
        burn: measured,
        load
      };
      calibrations.set(key, {
        burn: previous.burn + RECENT_SMOOTHING * (measured - previous.burn),
        load: previous.load + RECENT_SMOOTHING * (load - previous.load),
        reading: {
          at: Date.now(),
          utilization: window.utilization,
          resetsAt: window.resetsAt
        }
      });
    }
  }

  // An account window's calibration - none once the week it was measured in
  // has reset.
  function calibrationOf({ key, window }: { key: string; window: UsageWindow }) {
    const calibration = calibrations.get(key);
    const isThisWeeks =
      calibration !== undefined &&
      samplesOfWeek({
        samples: [calibration.reading],
        window
      }).length > 0;
    return isThisWeeks ? calibration : undefined;
  }

  // An account window's measured burn per unit of its working load - null
  // until it has been calibrated.
  function ratePerLoadOf({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
    const calibration = calibrationOf({
      key: sampleKey({
        accountKey,
        window
      }),
      window
    });
    return calibration === undefined ? null : calibration.burn / calibration.load;
  }

  // An account window's pace: its measured burn, raised to what its working
  // sessions run now (`projectedRate`). Right after a step only the measured burn
  // counts, so the step shows in the readings before the next one.
  function paceOf({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
    const measured =
      liveRate({
        accountKey,
        window
      }) ??
      pastTargetRate({
        window,
        daily: dailyRate(
          dailyReadings.get(
            sampleKey({
              accountKey,
              window
            })
          ) ?? []
        ),
        now: Date.now()
      });
    const isSettling = Date.now() - (steppedAt.get(accountKey) ?? 0) < MINIMUM_RATE_SPAN_MS;
    if (isSettling) {
      return measured;
    }

    return projectedRate({
      measured,
      ratePerLoad: ratePerLoadOf({
        accountKey,
        window
      }),
      load: accountLoad(accountKey)
    });
  }

  for (const [id, state] of Object.entries(
    readStoredJson({
      key: pacingStorageKey(),
      schema: PacedSessions
    }) ?? {}
  )) {
    paced.set(id, state);
  }

  for (const [key, readings] of Object.entries(
    readStoredJson({
      key: samplesStorageKey(),
      schema: StoredSamples
    }) ?? {}
  )) {
    samples.set(key, readings);
  }

  for (const [key, readings] of Object.entries(
    readStoredJson({
      key: dailyReadingsStorageKey(),
      schema: StoredSamples
    }) ?? {}
  )) {
    dailyReadings.set(key, readings);
  }

  function sessionOf(id: string) {
    return host.sessions().find(session => session.id === id);
  }

  sessionIdsSource = () => host.sessions().map(session => session.id);

  // A turn running, by the agent's own report or, for an agent that reports
  // nothing, by its output.
  function isWorking(id: string) {
    return agentReportsBusy(id) || sessionStatus(id) === SessionStatus.enum.working;
  }

  // Anything a pause would have to stop: its turn, or work it delegated -
  // subagents found on screen or by their transcripts.
  // A main agent waiting on its subagents is quiet on screen while they spend,
  // so pacing judges the session by `isSpending`, not by its turn alone.
  function isSpending(id: string) {
    return isWorking(id) || delegating.has(id);
  }

  async function noteDelegating(sessions: readonly AgentSession[]) {
    for (const session of sessions) {
      const isDelegating = !isWorking(session.id) && (await isRunningWork(session));
      if (isDelegating) {
        delegating.add(session.id);
      } else {
        delegating.delete(session.id);
      }
    }
  }

  async function isRunningWork(session: AgentSession) {
    return (
      isWorking(session.id) ||
      (await hasRunningSubagents({
        session,
        hasBackgroundAgents: backgroundAgentCount(session.id) > 0
      }))
    );
  }

  async function pause({
    session,
    kind,
    window,
    rate,
    keep,
    readyAt,
    continueAt,
    isResting
  }: {
    session: AgentSession;
    kind: PacedWindowKind;
    window: UsageWindow;
    rate: number;
    keep: number;
    readyAt: number;
    continueAt: number;
    isResting: boolean;
  }) {
    // Rested or stopped, a run the user continued is back on the regular
    // schedule until they continue it again.
    forgetContinuedRun(session.id);
    const now = Date.now();
    const restUntil = isResting
      ? slowRestUntil({
          keep,
          readyAt,
          now
        })
      : null;
    // Already idle - its turn ended since it was judged - so it is simply held:
    // nothing to stop, and no request typed in, which would only spend a turn.
    const isIdle = !(await isRunningWork(session));
    const isHoldable = canHoldRest(await interruptKeys(session.agent.command));
    const hasSubagents = await hasRunningSubagents({
      session,
      hasBackgroundAgents: backgroundAgentCount(session.id) > 0
    });
    const planned = pauseMethod({
      isHeld: isHoldable,
      isIdle,
      hasSubagents
    });
    const isStopPlanned = planned === PauseMethod.STOP;
    setPace({
      id: session.id,
      state: {
        phase: isStopPlanned ? PacePhase.enum.pausing : PacePhase.enum.paused,
        windowKind: kind,
        utilization: window.utilization,
        pausedAt: now,
        readyAt,
        continueAt,
        hasStoppedWork: planned === PauseMethod.ASK || isStopPlanned,
        rates: {
          [window.key]: rate
        },
        restUntil,
        restMs: restUntil === null ? null : restUntil - now,
        isHeld: isHoldable,
        isInterrupted: false
      }
    });
    record({
      id: session.id,
      text:
        restUntil === null
          ? "stopped"
          : `resting until ${spokenTime({
              time: restUntil,
              now
            })}`
    });
    recordObserved({
      sessionId: session.id,
      kind: restUntil === null ? ObservedKind.enum.stop : ObservedKind.enum.rest
    });
    await syncStops();
    await enforcePause({
      session,
      pausedAt: now,
      isIdle,
      hasSubagents,
      until: restUntil ?? continueAt
    });
  }

  // What a pause still needs once its control is written. A hold the hook was
  // never told of is no hold, so it is judged again as an agent without one.
  async function enforcePause({
    session,
    pausedAt,
    isIdle,
    hasSubagents,
    until
  }: {
    session: AgentSession;
    pausedAt: number;
    isIdle: boolean;
    hasSubagents: boolean;
    until: number;
  }) {
    const state = paced.get(session.id);
    if (state === undefined) {
      return;
    }

    const isHeld =
      state.isHeld &&
      isRestWritten({
        command: session.agent.command,
        conversationId: session.conversationId
      });
    const method = pauseMethod({
      isHeld,
      isIdle,
      hasSubagents
    });
    if (state.isHeld && !isHeld) {
      const isStop = method === PauseMethod.STOP;
      setPace({
        id: session.id,
        state: {
          ...state,
          phase: isStop ? PacePhase.enum.pausing : PacePhase.enum.paused,
          hasStoppedWork: isStop || method === PauseMethod.ASK,
          isHeld: false
        }
      });
      await syncStops();
    }

    if (method === PauseMethod.ASK) {
      await submitPastedPrompt({
        id: session.id,
        text: pauseRequest(
          spokenTime({
            time: until,
            now: pausedAt
          })
        ),
        wait: afterDelay
      });
      return;
    }

    if (method === PauseMethod.STOP) {
      void stopRunningSession({
        session,
        stopWrittenAt: pausedAt
      });
      return;
    }

    if (method === PauseMethod.HOLD) {
      await interruptHeld(session);
    }
  }

  // A held turn would sit there showing work, so it is ended and owed a
  // carry-on. Not while subagents run in the turn itself: ending it would end
  // them, where the hold only makes them wait.
  async function interruptHeld(session: AgentSession) {
    const id = session.id;
    // Once per pause: the session's status is the one sign of a running turn
    // every agent version gives, and a held one may keep reading as working.
    const isDue = sessionStatus(id) === SessionStatus.enum.working && paced.get(id)?.isInterrupted === false;
    if (!isDue) {
      return;
    }

    const hasForegroundSubagents =
      backgroundAgentCount(id) === 0 &&
      (await hasRunningSubagents({
        session,
        hasBackgroundAgents: false
      }));
    if (hasForegroundSubagents) {
      return;
    }

    const isInterrupted = await interruptTurn(session);
    const state = paced.get(id);
    if (!isInterrupted || state === undefined) {
      return;
    }

    setPace({
      id,
      state: {
        ...state,
        isInterrupted: true,
        hasStoppedWork: true
      }
    });
    record({
      id,
      text: "turn interrupted"
    });
  }

  // No request typed in - it would spend a turn: the hook refuses the next
  // tool call, delegated work's included, and the terminal stop presses the
  // agent's interrupt keys (`pacingInterrupt`).
  function stopRunningSession({ session, stopWrittenAt }: { session: AgentSession; stopWrittenAt: number }) {
    return stopThroughTerminal({
      session,
      stopWrittenAt,
      isStillStopping: () => isStoppingMidTurn(paced.get(session.id)),
      isWorking: () => isWorking(session.id),
      hasBackgroundAgents: () => backgroundAgentCount(session.id) > 0
    });
  }

  async function resume(id: string) {
    await pickUp({
      id,
      isOnlyAfterStoppedWork: true
    });
  }

  // Pick a paused session back up with a request saying PADE paused it and
  // naming the subagents the stop ended (`resumeRequest`) - unless it is
  // already working: one typed into a running turn would queue a stray one
  // behind it. Pacing's own resume goes only to work it stopped; an agent
  // that was idle stays so.
  async function pickUp({ id, isOnlyAfterStoppedWork }: { id: string; isOnlyAfterStoppedWork: boolean }) {
    const state = paced.get(id);
    if (state === undefined) {
      return;
    }

    const stopped = takeStoppedSubagents(id);
    await liftPause(id);

    const isNothingToContinue = isOnlyAfterStoppedWork && !state.hasStoppedWork;
    // An interrupted session may still report its held subagents as work, and
    // is owed its carry-on all the same.
    const isBusy = !state.isInterrupted && isWorking(id);
    const isContinueUnneeded = isBusy || isNothingToContinue;
    if (isContinueUnneeded) {
      return;
    }

    await submitPastedPrompt({
      id,
      text: resumeRequest(stopped),
      wait: afterDelay
    });
  }

  // End a pause: the hook stops refusing or holding the session's tool calls
  // (`syncStops` clears the stop and the rest) and any terminal stop still
  // pending is called off.
  async function liftPause(id: string) {
    forgetPace(id);
    forgetTerminalStop(id);
    await syncStops();
    restEndedAt.set(id, Date.now());
    record({
      id,
      text: "continued"
    });
  }

  // The user's own continue: unlike pacing's, it owns the run it starts.
  async function continueAnyway(id: string) {
    startContinuedRun(id);
    const session = sessionOf(id);
    await Promise.all([
      session && noteSessionPrompt(session),
      pickUp({
        id,
        isOnlyAfterStoppedWork: false
      })
    ]);
  }

  // A prompt was sent to a session pacing holds back: that turn runs on the
  // slower setup it has, but nothing refuses it. A pause lifts at once - before
  // the next scan, which would have read the new turn as pacing's stop still
  // finishing - and so do its subagents' holds and the spawn block, and no
  // continue is typed over the prompt. Pacing leaves the run alone until the
  // agent goes quiet, then paces it again.
  async function takeOver(id: string) {
    const session = sessionOf(id);
    if (session === undefined) {
      return;
    }

    const isPaused = paced.has(id);
    const isThrottled = sessionThrottle(id) !== null;
    const isHeldBack = isPaused || isThrottled || adapter.isSteppedDown(id);
    if (!isHeldBack) {
      return;
    }

    startContinuedRun(id);
    await setThrottlePart({
      target: {
        command: session.agent.command,
        conversationId: session.conversationId
      },
      throttle: NO_THROTTLE
    });

    if (isPaused) {
      await liftPause(id);
    }
  }

  // Back on pace. A session still finishing its step is left to stop first; one
  // the user took over is released; the rest continue, one per account at a time.
  async function release({
    session,
    accountKey,
    state
  }: {
    session: AgentSession;
    accountKey: string;
    state: PaceState;
  }) {
    const id = session.id;
    const isStillStopping = state.phase === PacePhase.enum.pausing && isWorking(id);
    if (isStillStopping) {
      return;
    }

    if (state.phase === PacePhase.enum.overridden) {
      forgetPace(id);
      recordObserved({
        sessionId: id,
        kind: ObservedKind.enum.release
      });
      return;
    }

    releasable.set(accountKey, [...(releasable.get(accountKey) ?? []), session]);
  }

  // The sessions back on pace continue one per account at a time, the lightest
  // first, each RELEASE_SPACING_MS after the last - so the account's usage shows
  // what that one spends before the next is let go, instead of every paused
  // session bursting back at once and tipping it straight over pace again.
  async function releaseOnePerAccount() {
    const now = Date.now();
    for (const [accountKey, sessions] of releasable) {
      const isSpaced = now - (lastReleaseAt.get(accountKey) ?? 0) >= RELEASE_SPACING_MS;
      const id = isSpaced
        ? lightestToRestore(
            sessions.map(session => ({
              id: session.id,
              load: totalDemand(loads.demandOf(session))
            }))
          )
        : null;
      if (id !== null) {
        lastReleaseAt.set(accountKey, now);
        recordObserved({
          sessionId: id,
          kind: ObservedKind.enum.release
        });
        await resume(id);
      }
    }

    releasable.clear();
  }

  // Still over pace: note the step finishing, or the user taking over. A held
  // session looks working - it is blocked inside a tool call - and is not
  // taken over; its user's prompt lifts the hold itself (`takeOver`).
  function hold({
    id,
    state,
    kind,
    window,
    rate,
    readyAt,
    continueAt
  }: {
    id: string;
    state: PaceState;
    kind: PacedWindowKind;
    window: UsageWindow;
    rate: number;
    readyAt: number;
    continueAt: number;
  }) {
    const next = heldPhase({
      state,
      isWorkingNow: isWorking(id) && !state.isHeld
    });
    const isNewlyTakenOver = next.phase === PacePhase.enum.overridden && state.phase !== PacePhase.enum.overridden;
    if (isNewlyTakenOver) {
      noteRestEnded({
        id,
        from: state.pausedAt
      });
    }

    setPace({
      id,
      state: {
        ...state,
        ...next,
        windowKind: kind,
        utilization: window.utilization,
        readyAt,
        continueAt,
        rates: {
          ...state.rates,
          [window.key]: rate
        }
      }
    });
  }

  // Take the first allowed step that still has somewhere to go. Effort and model
  // step down a notch at a time; resting gives way to a stop once it would need
  // more rest than work - or stays, when a stop isn't allowed.
  // An effort or model step, one notch down. Resolves whether it took one.
  async function stepModel({
    session,
    binding,
    step
  }: {
    session: AgentSession;
    binding: PaceBinding;
    step: PacingStep;
  }) {
    const hasStepped = await adapter.stepDown({
      session,
      restoreAt: binding.continueAt,
      step
    });
    if (!hasStepped) {
      return false;
    }

    record({
      id: session.id,
      text: `${STEP_HISTORY_TEXT[step]} - now ${adaptedChoice(session.id)?.current ?? ""}`
    });
    recordObserved({
      sessionId: session.id,
      kind: step === PacingStep.enum.effort ? ObservedKind.enum.stepEffortDown : ObservedKind.enum.stepModelDown
    });
    return true;
  }

  // Take the first step that still has somewhere to go, by the share of its
  // spend the round lets this session keep (null while unknown).
  async function climb({
    session,
    binding,
    keep,
    isCrowdedOut = false
  }: {
    session: AgentSession;
    binding: PaceBinding;
    keep: number | null;
    /** The sessions left alone leave nothing: rest now. */
    isCrowdedOut?: boolean;
  }) {
    const shed = keep === null ? null : shedFraction(keep);
    const restKeep = keep ?? binding.keep;
    for (const step of PACING_STEP_ORDER) {
      if (MODEL_STEPS.has(step)) {
        const isWorthStepping = isModelStepEnough({
          session,
          step,
          shed
        });
        if (!isWorthStepping) {
          continue;
        }

        const hasStepped = await stepModel({
          session,
          binding,
          step
        });
        if (hasStepped) {
          return;
        }

        continue;
      }

      const isResting = shouldRest({
        step,
        binding
      });
      const isTooSoonToRest =
        !isCrowdedOut &&
        isResting &&
        isBetweenRests({
          restEndedAt: restEndedAt.get(session.id) ?? null,
          keep: restKeep,
          now: Date.now()
        });
      if (isTooSoonToRest) {
        return;
      }

      const isStopping = step === PacingStep.enum.stop;
      if (isResting || isStopping) {
        await pause({
          session,
          ...binding,
          keep: restKeep,
          isResting
        });
        return;
      }
    }
  }

  // A working session not yet paused, judged against its account:
  // over pace (its binding), or on pace with room to step a stepped-down choice
  // back up. What to do about it is the account's call (`reportOf`, the account-wide round).
  function assessWorking({
    session,
    account,
    accountKey
  }: {
    session: AgentSession;
    account: AccountUsage | null;
    accountKey: string;
  }) {
    const now = Date.now();
    function rateOf(window: UsageWindow) {
      return paceOf({
        accountKey,
        window
      });
    }

    const binding = assessPace({
      account,
      now,
      isPaused: false,
      rateOf
    });
    if (binding === null) {
      verdicts.delete(session.id);
    } else {
      verdicts.set(session.id, {
        windowKind: binding.kind,
        windowKey: binding.window.key,
        agentId: session.agent.id,
        readyAt: binding.readyAt,
        resetAt: binding.continueAt
      });
    }

    const hasRoom =
      binding === null &&
      hasRoomToSpare({
        account,
        now,
        rateOf
      });
    return {
      session,
      accountKey,
      binding,
      hasRoom,
      isUnpaced:
        binding === null &&
        (rolledOver.has(accountKey) ||
          isAnyFitting({
            account,
            kind: PacedWindowKind.enum.weekly,
            now,
            rateOf
          })),
      canStepUp: hasRoom && adapter.isSteppedDown(session.id)
    };
  }

  type WorkingAssessment = ReturnType<typeof assessWorking>;

  // What an effort or model step would save, as a fraction of the session's
  // own load, priced by its cost weight - 0 when it has nowhere to go or what
  // the session runs is unknown.
  function modelStepSaving({ session, step }: { session: AgentSession; step: PacingStep }) {
    const running = sessionModel(session.id);
    if (running === null) {
      return 0;
    }

    const options = modelOptions(session.agent.command);
    const next =
      step === PacingStep.enum.effort
        ? lowerEffortChoice({
            model: running.id,
            effort: running.effort ?? null,
            options
          })
        : cheaperModelChoice({
            model: running.id,
            options
          });
    if (next === null) {
      return 0;
    }

    return (
      1 -
      costWeight(next) /
        costWeight({
          model: running.id,
          effort: running.effort ?? undefined
        })
    );
  }

  function isModelStepEnough({
    session,
    step,
    shed
  }: {
    session: AgentSession;
    step: PacingStep;
    shed: number | null;
  }) {
    return coversShed({
      saving: modelStepSaving({
        session,
        step
      }),
      shed
    });
  }

  // What the account-wide round is told of any session of this window: what it
  // demands, its running subagents apart.
  function reportedSession({ session, accountKey }: { session: AgentSession; accountKey: string }) {
    const demand = loads.demandOf(session);
    return {
      id: session.id,
      name: sessionLabel(session.id) ?? session.agent.label,
      accountKey,
      command: session.agent.command,
      conversationId: session.conversationId ?? null,
      reportedAt: Date.now(),
      load: demand.own,
      subagents: demand.subagents
    };
  }

  // A resting session counts toward the level with its demand, and no more.
  function restingReports() {
    return host
      .sessions()
      .filter(session => isResting(session.id))
      .map(session => ({
        ...reportedSession({
          session,
          accountKey: accountKeys.get(session.id) ?? session.agent.id
        }),
        isResting: true,
        isUnpaced: false,
        overPace: null,
        canStepUp: false,
        hasRoom: false
      }));
  }

  // A working session as the account-wide round sees it: over pace, what the
  // account must shed and what an effort or model step would save.
  function reportOf(assessment: WorkingAssessment) {
    const { session, binding } = assessment;
    return {
      ...reportedSession(assessment),
      isResting: false,
      isUnpaced: assessment.isUnpaced,
      overPace:
        binding === null
          ? null
          : {
              shed: shedFraction(binding.keep),
              effortSaving: modelStepSaving({
                session,
                step: PacingStep.enum.effort
              }),
              modelSaving: modelStepSaving({
                session,
                step: PacingStep.enum.model
              }),
              restEndedAt: restEndedAt.get(session.id) ?? null,
              isShortOfStretch: isShortOfStretch(binding)
            },
      canStepUp: assessment.canStepUp,
      hasRoom: assessment.hasRoom
    };
  }

  // A session of this window the round stepped: its next allowed step, by the
  // window that held it when this window judged it. Another window's is not
  // this one's to take.
  async function climbAssessed({ sessionId, keep, isCrowdedOut }: RoundPlan["climb"][number]) {
    const assessment = assessed.get(sessionId);
    const binding = assessment?.binding ?? null;
    if (assessment === undefined || binding === null) {
      return;
    }

    await climb({
      session: assessment.session,
      binding,
      keep,
      isCrowdedOut
    });
  }

  async function restoreAssessed(id: string) {
    const assessment = assessed.get(id);
    if (assessment === undefined) {
      return;
    }

    if (await adapter.stepUp(assessment.session)) {
      record({
        id,
        text: "stepped back up"
      });
      recordObserved({
        sessionId: id,
        kind: ObservedKind.enum.stepUp
      });
    }
  }

  // The round's say over this window's sessions: the ones it steps take their
  // next step, the ones it restores climb back, and every window starts the
  // burn rate of an account a step went to over - the old pace no longer says
  // anything about the new one.
  async function takePlan(plan: RoundPlan) {
    for (const climbing of plan.climb) {
      await climbAssessed(climbing);
    }

    for (const id of plan.restore) {
      await restoreAssessed(id);
    }

    assessed.clear();
    for (const accountKey of plan.steppedAccounts) {
      forgetSamples(accountKey);
      steppedAt.set(accountKey, Date.now());
    }
  }

  // Tell each session's agent whether pacing is stopping it, so the stop holds
  // mid-turn - for the session and every subagent it runs - until it has
  // stopped (`pausing`); a stopped session is idle, and a turn it starts after
  // is the user's own. A session gone since is let go too, so a resumed
  // conversation never starts out stopped.
  //
  // Every open session that isn't stopping is told so each time, not just the
  // ones this instance stopped: a stop written before the window reloaded is
  // in no one's memory, and was left blocking every tool call for good. The
  // writes skip an unchanged value, so this costs nothing once settled.
  //
  // The rest is reconciled the same way: a held pause hands its end to the
  // hook, every other open session - and any that closed - is told none.
  async function syncStops() {
    const isStopping = new SvelteMap<string, ControlTarget>();
    for (const session of host.sessions()) {
      const target = {
        command: session.agent.command,
        conversationId: session.conversationId
      };
      const restUntil = heldRestUntil(paced.get(session.id));
      if (restUntil !== null) {
        resting.set(session.id, target);
      }

      await setRestPart({
        target,
        restUntil
      });

      if (isStoppingMidTurn(paced.get(session.id))) {
        isStopping.set(session.id, target);
      } else {
        await setStopPart({
          target,
          isStopped: false
        });
      }
    }

    for (const [id, target] of isStopping) {
      stopping.set(id, target);
      await setStopPart({
        target,
        isStopped: true
      });
    }

    for (const [id, target] of stopping) {
      if (!isStopping.has(id)) {
        stopping.delete(id);
        await setStopPart({
          target,
          isStopped: false
        });
      }
    }

    for (const [id, target] of resting) {
      if (heldRestUntil(paced.get(id)) === null) {
        resting.delete(id);
        await setRestPart({
          target,
          restUntil: null
        });
      }
    }
  }

  // As its window resets a paused session continues on its own -
  // unless the user took it over, which ends the pause.
  async function continueAtReset({ id, state }: { id: string; state: PaceState }) {
    if (state.phase === PacePhase.enum.overridden) {
      forgetPace(id);
      recordObserved({
        sessionId: id,
        kind: ObservedKind.enum.release
      });
      return;
    }

    recordObserved({
      sessionId: id,
      kind: ObservedKind.enum.resume
    });
    await resume(id);
  }

  // While the sessions left alone spend all there is, a pause stays: a rest
  // that runs out starts over instead of buying a stretch of work. One still
  // finishing its step is let through, to be seen stopping.
  function staysForOthers({
    id,
    state,
    account,
    accountKey,
    isDue
  }: {
    id: string;
    state: PaceState;
    account: AccountUsage | null;
    accountKey: string;
    isDue: boolean;
  }) {
    const now = Date.now();
    const isCrowded =
      account !== null &&
      now < state.continueAt &&
      isCrowdedOut({
        accountKey,
        account
      });
    if (!isCrowded) {
      return false;
    }

    if (!isDue) {
      return state.phase !== PacePhase.enum.pausing;
    }

    setPace({
      id,
      state: {
        ...state,
        restUntil: slowRestUntil({
          keep: 0,
          readyAt: state.continueAt,
          now
        })
      }
    });
    return true;
  }

  // A paused session: continue it at the end of its rest or its window, or move
  // it along as its runway reaches the reset. An unreadable account leaves it be.
  async function advancePaced({
    session,
    state,
    account,
    accountKey
  }: {
    session: AgentSession;
    state: PaceState;
    account: AccountUsage | null;
    accountKey: string;
  }) {
    const id = session.id;
    const now = Date.now();
    // A rest counts from when the session stopped (`hold`), so one still
    // stopping - or stopped since the last scan - hasn't begun resting yet.
    const isRestOver = !isRestPending(state) && state.restUntil !== null && now >= state.restUntil;
    const isStillStopping = state.phase === PacePhase.enum.pausing && isWorking(id);
    const isDue = now >= state.continueAt || (isRestOver && !isStillStopping);
    const isStaying = staysForOthers({
      id,
      state,
      account,
      accountKey,
      isDue
    });
    if (isStaying) {
      return;
    }

    if (isDue) {
      await continueAtReset({
        id,
        state
      });
      return;
    }

    if (account === null) {
      return;
    }

    // The pace it was held at, unless that was in a week since reset.
    function rateOf(window: UsageWindow) {
      const held = isSinceWeekStarted({
        at: state.pausedAt,
        window
      })
        ? state.rates[window.key]
        : undefined;
      return (
        held ??
        liveRate({
          accountKey,
          window
        })
      );
    }

    const binding = assessPace({
      account,
      now,
      isPaused: true,
      rateOf
    });
    // The window that held it now lasts to its reset: it goes on at once, not
    // one at a time.
    const isWindowFree =
      binding === null &&
      isAnyFitting({
        account,
        kind: state.windowKind,
        now,
        rateOf
      });
    if (isWindowFree) {
      await continueAtReset({
        id,
        state
      });
      return;
    }

    // A stop is only for a window not even the slowest rhythm fits; one that
    // has room goes back to work and is judged afresh.
    const isStopWithRoom =
      binding !== null &&
      state.restMs === null &&
      !isOutOfRoom({
        ...binding,
        now
      });
    if (binding === null || isStopWithRoom) {
      await release({
        session,
        accountKey,
        state
      });
      return;
    }

    hold({
      id,
      state,
      ...binding
    });

    // A pause whose turn was not yet showing when it began is ended now.
    if (state.isHeld) {
      await interruptHeld(session);
    }
  }

  // Skipped by the user, mid model switch, the user's own run, or a handoff
  // successor still reading: pacing doesn't touch the session this scan. A
  // run the user continued is theirs through its background work too: the main
  // turn often ends within seconds of launching the agents that do the job.
  function isLeftAlone(session: AgentSession) {
    const id = session.id;
    return (
      isSkipped(id) ||
      isModelSwitchApplying(id) ||
      judgeRun({
        session,
        isRunActive: isWorking(id) || backgroundAgentCount(id) > 0
      }) ||
      judgeShield({
        id,
        isWorkingNow: isWorking(id)
      })
    );
  }

  // The same, read without moving either judgement on.
  function isExempt(session: AgentSession) {
    const id = session.id;
    return isSkipped(id) || isModelSwitchApplying(id) || isRunTheirs(session) || isShieldedNow(id);
  }

  // What an account's spending sessions in this window load it by, and the
  // part of it pacing leaves alone.
  function chargedLoad(accountKey: string) {
    let exemptLoad = 0;
    let totalLoad = 0;
    for (const session of host.sessions()) {
      const isCounted = accountKeys.get(session.id) === accountKey && isSpending(session.id) && !isResting(session.id);
      if (!isCounted) {
        continue;
      }

      const load = loads.loadOf(session);
      totalLoad += load;
      exemptLoad += isExempt(session) ? load : 0;
    }

    return {
      exemptLoad,
      totalLoad
    };
  }

  // Whether the sessions left alone already spend all the account may.
  function isCrowdedOut({ accountKey, account }: { accountKey: string; account: AccountUsage }) {
    const charged = chargedLoad(accountKey);
    if (charged.exemptLoad <= 0) {
      return false;
    }

    const binding = assessPace({
      account,
      now: Date.now(),
      isPaused: false,
      rateOf: window =>
        paceOf({
          accountKey,
          window
        })
    });
    return (
      binding !== null &&
      isNothingLeft({
        ...charged,
        keep: binding.keep
      })
    );
  }

  // The sessions left alone, for the round to take their spend off first.
  function exemptReports() {
    return host
      .sessions()
      .filter(session => accountKeys.has(session.id) && isSpending(session.id) && isExempt(session))
      .map(session => ({
        ...reportedSession({
          session,
          accountKey: accountKeys.get(session.id) ?? session.agent.id
        }),
        isExempt: true,
        isResting: false,
        isUnpaced: false,
        overPace: null,
        canStepUp: false,
        hasRoom: false
      }));
  }

  function isSkipped(id: string) {
    return (skippedUntil.get(id) ?? 0) > Date.now();
  }

  // Leave a session alone until `until` - never shortening a longer hold the
  // user asked for before.
  function holdAlone({ id, until }: { id: string; until: number }) {
    skippedUntil.set(id, Math.max(until, skippedUntil.get(id) ?? 0));
  }

  // What the loop alone knows of a session, for the backend engine's report.
  // Reads only - the shields' own checks (`judgeRun`, `judgeShield`)
  // move their state on, and are made once per scan by `paceSession`.
  function ownedFactsOf(session: AgentSession) {
    const id = session.id;
    return {
      isWorking: isSpending(id),
      isSkipped: isSkipped(id),
      isContinuedRun: isRunTheirs(session),
      isShielded: isShieldedNow(id),
      restEndedAt: restEndedAt.get(id) ?? null,
      workingShare: loads.workingShare(id),
      ownLoad: loads.demandOf(session).own,
      subagents: loads.demandOf(session).subagents,
      pace: paceFactsOf(paced.get(id))
    };
  }

  async function paceSession({
    session,
    account,
    accountKey
  }: {
    session: AgentSession;
    account: AccountUsage | null;
    accountKey: string;
  }) {
    const id = session.id;
    const isOwnedElsewhere = hasUsageLimit(id) || host.isHandingOff(id);
    if (isOwnedElsewhere) {
      forgetPace(id);
      return null;
    }

    if (isLeftAlone(session)) {
      return null;
    }

    markJudged(id);
    const state = paced.get(id);
    if (state === undefined) {
      return isSpending(id)
        ? assessWorking({
            session,
            account,
            accountKey
          })
        : null;
    }

    await advancePaced({
      session,
      state,
      account,
      accountKey
    });
    return null;
  }

  // Hold the account's pace against the presence boost, and say when the
  // continued runs alone will not last.
  function judgeAccount({ accountKey, account }: { accountKey: string; account: AccountUsage }) {
    function rateOf(window: UsageWindow) {
      return paceOf({
        accountKey,
        window
      });
    }

    judgeBoostFit({
      accountKey,
      account,
      rateOf
    });
    const { exemptLoad, totalLoad } = chargedLoad(accountKey);
    noteOvershoot({
      accountKey,
      overshoot: continuedOvershoot({
        account,
        now: Date.now(),
        rateOf,
        exemptShare: totalLoad > 0 ? exemptLoad / totalLoad : 0
      })
    });
  }

  // Take one reading per account per scan, and only while one of its sessions
  // works - the burn rate measures work, not idle time.
  function sampleOnce({
    session,
    account,
    accountKey,
    sampled,
    now
  }: {
    session: AgentSession;
    account: AccountUsage | null;
    accountKey: string;
    sampled: Set<string>;
    now: number;
  }) {
    const shouldSample = account !== null && isSpending(session.id) && !sampled.has(accountKey);
    if (!shouldSample) {
      return;
    }

    sampled.add(accountKey);
    judgeAccount({
      accountKey,
      account
    });
    recordSamples({
      accountKey,
      account,
      now
    });
    calibrate({
      accountKey,
      account
    });
    forecasts.set(
      session.agent.id,
      paceForecasts({
        account,
        now,
        rateOf: window =>
          paceOf({
            accountKey,
            window
          }),
        dailyRateOf: window =>
          dailyRate(
            dailyReadings.get(
              sampleKey({
                accountKey,
                window
              })
            ) ?? []
          )
      })
    );
  }

  // Track each session's recent share of working time, and forget closed sessions.
  function trackSessions(sessions: readonly AgentSession[]) {
    const open = new SvelteSet(sessions.map(session => session.id));
    for (const id of paced.keys()) {
      if (!open.has(id)) {
        forgetPace(id);
      }
    }

    loads.trackWorking({
      sessions,
      smoothing: RECENT_SMOOTHING
    });
  }

  // One session worth a look, against its account (read once per agent per
  // scan): paced, or stood down while pacing is off. A working one not yet
  // paused comes back as its assessment for its account.
  async function lookAt({
    session,
    accounts,
    sampled,
    now
  }: {
    session: AgentSession;
    accounts: Map<string, Promise<AccountUsage | null>>;
    sampled: Set<string>;
    now: number;
  }) {
    if (!host.isOn()) {
      await standDown(session);
      return null;
    }

    let pending = accounts.get(session.agent.id);
    if (pending === undefined) {
      pending = readAccount(session);
      accounts.set(session.agent.id, pending);
    }

    const account = await pending;
    const accountKey = account?.account ?? session.agent.id;
    accountKeys.set(session.id, accountKey);

    if (account !== null) {
      noteWeek({
        accountKey,
        account,
        now
      });
    }

    sampleOnce({
      session,
      account,
      accountKey,
      sampled,
      now
    });
    return await paceSession({
      session,
      account,
      accountKey
    });
  }

  // One look at every session worth a look - working ones that may need pacing,
  // paced ones that may continue - then this window's working sessions go to
  // the account-wide round, which every window's sessions share.
  async function scan() {
    const sessions = host.sessions();
    const now = Date.now();
    await noteDelegating(host.isOn() ? sessions : []);
    trackSessions(sessions);
    await carryOnAfterSpawnRefusals({
      sessions,
      isWorking,
      isPaused: id => paced.has(id)
    });
    await loads.measure({
      sessions: host.isOn() ? sessions.filter(session => isSpending(session.id)) : [],
      now
    });
    await adapter.restore({
      sessions,
      now
    });

    const accounts = new SvelteMap<string, Promise<AccountUsage | null>>();
    const sampled = new SvelteSet<string>();
    assessed.clear();
    rolledOver.clear();
    clearOvershoots();
    await refreshUserAway();
    for (const session of sessions) {
      adapter.dropOutrun(session);
      const isWorthALook = paced.has(session.id) || isSpending(session.id) || adapter.isSteppedDown(session.id);
      const assessment = isWorthALook
        ? await lookAt({
            session,
            accounts,
            sampled,
            now
          })
        : null;
      if (assessment !== null) {
        assessed.set(session.id, assessment);
      }
    }

    await syncStops();
    await round.submit({
      label: windowLabel(),
      at: now,
      sessions: [
        ...[...assessed.values()].map(assessment => reportOf(assessment)),
        ...restingReports(),
        ...(host.isOn() ? exemptReports() : [])
      ]
    });
    await releaseOnePerAccount();
    await sendPacingReport({
      sessions,
      at: now,
      isPacingOn: host.isOn(),
      isHandingOff: id => host.isHandingOff(id),
      ownedOf: ownedFactsOf
    });
  }

  // Pacing turned off for the session's project: let it be if paused, and put
  // it back on its own choice if stepped down.
  async function standDown(session: AgentSession) {
    verdicts.delete(session.id);
    await resume(session.id);
    await adapter.restoreSession(session);
  }

  async function tick() {
    timer = undefined;

    if (isDisposed) {
      return;
    }

    await scan();
    schedule();
  }

  function schedule() {
    if (isDisposed || timer !== undefined) {
      return;
    }

    timer = setTimeout(tick, POLL_MS);
  }

  controller = {
    async ease(id) {
      const session = sessionOf(id);
      if (session === undefined) {
        return;
      }

      forgetSamples(accountKeys.get(id));

      if (paced.has(id)) {
        await continueAnyway(id);
        return;
      }

      if (await adapter.stepUp(session)) {
        // The user's call holds: left alone a while, the session isn't stepped
        // straight back down by the next round while the account is over pace.
        holdAlone({
          id,
          until: Date.now() + EASE_HOLD_MS
        });
        record({
          id,
          text: "eased a step"
        });
      }
    },
    async skip(id) {
      const session = sessionOf(id);
      if (session === undefined) {
        return;
      }

      const until =
        paced.get(id)?.continueAt ??
        verdicts.get(id)?.resetAt ??
        lastPacedReset(latestAccount(session.agent.id)) ??
        Date.now() + SKIP_FALLBACK_MS;
      holdAlone({
        id,
        until
      });
      verdicts.delete(id);
      // Left alone, the session drops out of the round's reports, which lifts
      // its subagents' holds next round; lift them now, so a blocked spawn
      // works at once.
      await setThrottlePart({
        target: {
          command: session.agent.command,
          conversationId: session.conversationId
        },
        throttle: NO_THROTTLE
      });
      await resume(id);
      await adapter.restoreSession(session);
      record({
        id,
        text: `left alone until ${spokenTime({
          time: until,
          now: Date.now()
        })}`
      });
    },
    resume: continueAnyway,
    takeOver
  };

  return {
    /** Every session waiting on PADE or the user to continue - each agent paced
     *  against its own account - with its id and status line. */
    get pauses() {
      const pauses = [];
      for (const session of host.sessions()) {
        const state = paced.get(session.id);
        const isWaiting = state !== undefined && state.phase !== PacePhase.enum.overridden;
        if (!isWaiting) {
          continue;
        }

        pauses.push({
          id: session.id,
          note: pacingNote({
            agent: session.agent.label,
            state,
            now: Date.now()
          })
        });
      }

      return pauses;
    },
    /** The user picks a paused session back up now, and pacing lets that run be. */
    continueNow: continueAnyway,
    /** Start the poll; reads nothing reactive, so the `$effect` runs it once. */
    check: schedule,
    dispose() {
      isDisposed = true;
      round.dispose();
      controller = null;
      sessionIdsSource = null;
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
