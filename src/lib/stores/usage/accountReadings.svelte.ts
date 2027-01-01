// The one place an agent's account usage is read from the backend, and the
// newest reading of each agent's account it brought. Everything that shows or
// acts on an account's windows - the usage meter, pacing, its tab badge, the
// handoff, the pickers - reads through here, so the same window never shows
// two numbers because two readers asked at different times. It also keeps the
// meter's view of every running agent's account: the polling, the last good
// readings that stand in while an endpoint refuses, and the refresh at each
// window's reset (`trackAccountReadings`).

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { AgentId } from "@/lib/agent/agent-id";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import { prefs } from "@/lib/settings/settings.svelte";
import { refreshLimitResetOffers } from "@/lib/stores/usage/limitReset.svelte";
import { refreshPresence, withForecast } from "@/lib/stores/usage/presence.svelte";
import type { AccountUsage, NoReading } from "@/lib/types/usage";
import { noReadingsOf, pendingResetBoundaries, withLastGoodReadings } from "@/lib/usage/meter/usage-meter";
import type { KeptReading } from "@/lib/usage/meter/usage-meter";
import { decideWeeklyTarget, withWeeklyBudgets } from "@/lib/usage/pacing/target/weekly-target";
import type { WeeklyTarget } from "@/lib/usage/pacing/target/weekly-target";
import { latestOnly } from "@/lib/util/async/latest-only";
import { settledValue } from "@/lib/util/async/settled";

const latest = new SvelteMap<string, AccountUsage>();

/** The backend caches each account (~3 min), so the meter polls slowly. */
const ACCOUNT_REFRESH_MS = 180_000;
const RESET_SETTLE_MS = 1_000;

// Which agents have a reading to show (an hour-old one stands in while the
// endpoint refuses); the numbers themselves are the newest any reader brought
// (`latestAccount`), so pacing's badge and the meter never disagree.
let shownAccounts = $state<ReadonlyMap<string, AccountUsage | null>>(new Map());
// Why each agent's latest ask brought no reading (signed out, sign-in expired,
// …), so a pill without numbers can say so instead of a bare dash.
let noReadings = $state<ReadonlyMap<string, NoReading>>(new Map());
// Each agent's last real reading, so one refused request (Claude's usage
// endpoint rate-limits) doesn't blank its pill - see withLastGoodReadings.
let keptReadings: ReadonlyMap<string, KeptReading> = new Map();
// The agents the meter last asked about, for a refresh nothing else drives.
let trackedAgents: readonly string[] = [];
const refreshedResetBoundaries = new SvelteSet<string>();
// The meter's loads (first read, poll, forced refresh) share one channel, so an
// older load landing late never overwrites a newer one's readings.
const settleLoad = latestOnly();

// Saved straight through the settings queue rather than `updatePrefs`, which
// also repaints the appearance and needs a window to do it.
async function saveWeeklyTarget(weeklyUsageTarget: WeeklyTarget) {
  prefs.weeklyUsageTarget = weeklyUsageTarget;
  await sendSettingsMessage(Command.SET_PREFS, {
    patch: {
      weeklyUsageTarget
    }
  });
}

/** Read an agent's account and keep the reading as its newest. A reading with
 *  no account (signed out, a refused request) leaves the newest one standing:
 *  each reader decides what a missing reading means for it. */
export async function fetchAccountReading({
  agent,
  shouldForceRefresh = false
}: {
  agent: string;
  shouldForceRefresh?: boolean;
}) {
  const reading = await sendMessage(Command.USAGE_ACCOUNT_AGENT, {
    agent,
    shouldForceRefresh
  });
  if (reading.account === null) {
    return reading;
  }

  latest.set(agent, reading.account);
  const target = prefs.weeklyUsageTarget;
  if (target) {
    const decided = decideWeeklyTarget({
      target,
      agent,
      account: reading.account
    });
    if (decided !== target) {
      await saveWeeklyTarget(decided);
    }
  }

  await refreshPresence({
    agent,
    account: reading.account
  });
  return {
    ...reading,
    account: latestAccount(agent)
  };
}

/** Ask for presence afresh over the newest reading - for the moment the switch
 *  is turned on. */
export async function rereadPresence(agent: string) {
  const account = latest.get(agent);
  if (account !== undefined) {
    await refreshPresence({
      agent,
      account
    });
  }
}

/** An agent's newest account reading (reactive), or null before its first. */
export function latestAccount(agent: string) {
  const account = latest.get(agent);
  if (account === undefined) {
    return null;
  }

  const target = prefs.weeklyUsageTarget;
  const budgeted = target
    ? withWeeklyBudgets({
        target,
        agent,
        account
      })
    : account;
  return withForecast({
    agent,
    account: budgeted
  });
}

/** Take `percentage` as the weekly target, judging every limit read so far
 *  against where it stands now. */
export async function chooseWeeklyTarget(percentage: number) {
  let target: WeeklyTarget = {
    percentage,
    chosenAt: Date.now(),
    decided: {}
  };
  for (const [agent, account] of latest) {
    target = decideWeeklyTarget({
      target,
      agent,
      account
    });
  }

  await saveWeeklyTarget(target);
}

/** The meter's accounts, keyed by agent id: the newest reading of each agent
 *  that has one to show, null for an agent with no usable usage signal. */
export function shownAccountReadings() {
  return new SvelteMap(
    [...shownAccounts].map(([id, account]) => [id, account === null ? null : (latestAccount(id) ?? account)])
  );
}

/** Why each agent's latest ask brought no reading. */
export function accountNoReadings() {
  return noReadings;
}

// Fetch each agent's account in parallel. An agent with no local usage signal
// resolves to null and shows as unknown - never fabricated - unless it had a
// real reading within the last hour, which stands in while the endpoint refuses.
async function fetchAccountEntries({
  agents,
  shouldForceRefresh
}: {
  agents: readonly string[];
  shouldForceRefresh: boolean;
}) {
  return Promise.all(
    agents.map(
      async id =>
        [
          id,
          await settledValue({
            promise: fetchAccountReading({
              agent: id,
              shouldForceRefresh
            }),
            fallback: null
          })
        ] as const
    )
  );
}

/** Load the tracked agents' accounts and show them, unless a newer load was
 *  asked for meanwhile: only the newest answer is written, in one step, so the
 *  kept readings are never updated from a stale copy. */
async function loadTrackedAccounts({ shouldForceRefresh = false }: { shouldForceRefresh?: boolean } = {}) {
  const answer = await settleLoad({
    promise: fetchAccountEntries({
      agents: trackedAgents,
      shouldForceRefresh
    }),
    isCurrent: () => true
  });
  if (!answer.isFresh) {
    return;
  }

  const entries = answer.value;
  noReadings = noReadingsOf(entries);
  const read = withLastGoodReadings({
    fresh: new Map(entries.map(([id, reading]) => [id, reading?.account ?? null])),
    kept: keptReadings,
    now: Date.now()
  });
  keptReadings = read.kept;
  shownAccounts = read.accounts;

  // Each meter reading of Claude re-checks the free reset, so the offer
  // follows the meter's own refresh instead of keeping a timer of its own.
  const hasClaudeReading = read.accounts.has(AgentId.CLAUDE);
  if (hasClaudeReading) {
    await refreshLimitResetOffers();
  }
}

/** Read every tracked agent's account afresh, past the backend's cache - after
 *  a window resets or a free reset is spent. */
export async function refreshAccountReadings() {
  await loadTrackedAccounts({
    shouldForceRefresh: true
  });
}

/** Keep the accounts of the agents `agents` lists read for as long as the
 *  calling component lives: once at once and whenever the list changes, every
 *  few minutes after, and the moment one of their windows resets. */
export function trackAccountReadings(agents: () => readonly string[]) {
  $effect(() => {
    trackedAgents = agents();
    queueMicrotask(async () => await loadTrackedAccounts());
  });

  $effect(() => {
    const accountTimer = setInterval(async () => await loadTrackedAccounts(), ACCOUNT_REFRESH_MS);
    return () => clearInterval(accountTimer);
  });

  // Refresh the moment a window resets: at once for one that already passed,
  // otherwise on a timer set for the soonest one ahead.
  $effect(() => {
    const currentTime = Date.now();
    const { expired, next } = pendingResetBoundaries({
      accounts: shownAccountReadings(),
      refreshed: refreshedResetBoundaries,
      now: currentTime
    });
    if (expired) {
      refreshedResetBoundaries.add(expired.value);
      queueMicrotask(refreshAccountReadings);
      return;
    }

    if (!next) {
      return;
    }

    const timer = setTimeout(
      async () => {
        refreshedResetBoundaries.add(next.value);
        await refreshAccountReadings();
      },
      next.time - currentTime + RESET_SETTLE_MS
    );
    return () => clearTimeout(timer);
  });
}
