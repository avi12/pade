// Pacing's state, persisted across reloads: each session's pace, why it is held,
// what pacing did to it, skips, rests, forecasts and the usage samples rates
// are measured from. Written by the pacing loop (usagePacing), read through
// pacingStatus.

import { SvelteMap } from "svelte/reactivity";

import { windowLabel } from "@/lib/ipc/platform";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { forgetLeftAlone } from "@/lib/stores/usage/continuedRuns.svelte";
import { forgetEndedSubagents } from "@/lib/stores/usage/pacingInterrupt.svelte";
import { forgetLoads, noteRestEnded } from "@/lib/stores/usage/pacingLoads.svelte";
import type { PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage, UsageWindow } from "@/lib/types/usage";
import { burnRate, withBurnReading, withDailyReading } from "@/lib/usage/pacing/engine/rate/burn-rate";
import type { UsageSample } from "@/lib/usage/pacing/engine/rate/burn-rate";
import type { PaceForecast } from "@/lib/usage/pacing/engine/rate/usage-pace";
import { samplesOfWeek } from "@/lib/usage/pacing/engine/rate/week-reset";
import { PacedSessions } from "@/lib/usage/pacing/session-control/pause/pace-state";
import type { PaceState } from "@/lib/usage/pacing/session-control/pause/pace-state";
import { PacePhase } from "@/lib/usage/pacing/shadow-report/pacing-report";
import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { z } from "@/lib/zod";

/** How many of a session's pacing actions its badge keeps. */
const HISTORY_LENGTH = 6;

export const paced = new SvelteMap<string, PaceState>();
/** Why each held session is held: the window that holds it - named, so how
 *  much of it is used is read live (`liveVerdict`) - and its numbers. */
export const verdicts = new SvelteMap<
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
export const histories = new SvelteMap<
  string,
  {
    at: number;
    text: string;
  }[]
>();
/** Sessions the user told pacing to leave alone, and until when. */
export const skippedUntil = new SvelteMap<string, number>();
/** Each agent's account forecast per window, for the Config panel's live lines. */
export const forecasts = new SvelteMap<string, Partial<Record<PacedWindowKind, PaceForecast>>>();
/** When each session's last rest (or stop) ended. */
export const restEndedAt = new SvelteMap<string, number>();

/** The account each session bills, as last read - so an override can start its
 *  burn rate over. */
export const accountKeys = new SvelteMap<string, string>();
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
export const dailyReadings = new SvelteMap<string, UsageSample[]>();

/** Keyed by window label, like the session snapshot, so a window rebuilt after
 *  a crash finds the pauses of the sessions it re-attaches. */
function pacingStorageKey() {
  return `pade.usage-pacing:${windowLabel()}`;
}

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

/** Read the pauses and readings a reloaded window left behind. */
export function hydratePacing() {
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
}

export function setPace({ id, state }: { id: string; state: PaceState }) {
  paced.set(id, state);
  remember();
}

export function forgetPace(id: string) {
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
export function restingSince(id: string) {
  const state = paced.get(id);
  const isHeldByPacing = state !== undefined && state.phase !== PacePhase.enum.overridden;
  return isHeldByPacing ? state.pausedAt : null;
}

/** Whether pacing has a session resting - not stopped for a spent window. */
export function isResting(id: string) {
  return restingSince(id) !== null && paced.get(id)?.restUntil !== null;
}

export function record({ id, text }: { id: string; text: string }) {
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
      forgetEndedSubagents(id);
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

export function sampleKey({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
  return `${accountKey}:${window.key}`;
}

export function recordSamples({
  accountKey,
  account,
  now
}: {
  accountKey: string;
  account: AccountUsage;
  now: number;
}) {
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
    samples.set(
      key,
      withBurnReading({
        samples: samples.get(key) ?? [],
        reading
      })
    );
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
export function forgetSamples(accountKey: string | undefined) {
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

export function liveRate({ accountKey, window }: { accountKey: string; window: UsageWindow }) {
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
