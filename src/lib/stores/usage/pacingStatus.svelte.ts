// Reactive selectors over pacing's state for the UI: what holds a session, its
// active steps, how many sessions are slowed and each agent's forecast. Read by
// the pacing badge, the Config panel and the hold and pause stores.

import { latestAccount } from "@/lib/stores/usage/accountReadings.svelte";
import { continueTime, isRestPending } from "@/lib/stores/usage/pacing-notes";
import { throttledSessions } from "@/lib/stores/usage/pacingControl.svelte";
import { forecasts, histories, paced, verdicts } from "@/lib/stores/usage/pacingStore.svelte";
import { adaptedSteps } from "@/lib/stores/usage/usageAdapt.svelte";
import { type PacedWindowKind, PacingStep } from "@/lib/types/pacing";
import { isThrottling } from "@/lib/usage/pacing/engine/round/account-round";
import { PACING_STEP_ORDER } from "@/lib/usage/pacing/engine/steps/pacing-policy";
import { PacePhase } from "@/lib/usage/pacing/shadow-report/pacing-report";

/** The live loop's sessions, for the count of those pacing slows. */
let sessionIdsSource: (() => string[]) | null = null;

/** The live pacing loop hands the status selectors its session ids, and takes
 *  them back on dispose. */
export function setSessionIdsSource(source: (() => string[]) | null) {
  sessionIdsSource = source;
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
export function sessionThrottle(id: string) {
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
