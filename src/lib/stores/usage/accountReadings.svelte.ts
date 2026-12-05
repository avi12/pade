// The one place an agent's account usage is read from the backend, and the
// newest reading of each agent's account it brought. Everything that shows or
// acts on an account's windows - the usage meter, pacing, its tab badge, the
// handoff, the pickers - reads through here, so the same window never shows
// two numbers because two readers asked at different times.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import { prefs } from "@/lib/settings/settings.svelte";
import { boostedByPresence, refreshPresence } from "@/lib/stores/usage/presence.svelte";
import type { AccountUsage } from "@/lib/types/usage";
import { decideWeeklyTarget, withWeeklyBudgets } from "@/lib/usage/pacing/target/weekly-target";
import type { WeeklyTarget } from "@/lib/usage/pacing/target/weekly-target";

const latest = new SvelteMap<string, AccountUsage>();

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

/** Ask for presence afresh over the newest reading - for the moment the boost
 *  is switched on. */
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
  return boostedByPresence({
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
