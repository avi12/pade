// The newest presence reading for each weekly window, one store for pacing and
// the pacing card. Read only while "work more while I'm here" is on.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { prefs } from "@/lib/settings/settings.svelte";
import type { PresenceReading } from "@/lib/types/presence";
import { UsageWindowKind } from "@/lib/types/usage";
import type { AccountUsage } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { expectedReturn } from "@/lib/usage/pacing/engine/rate/absence-plan";
import { settledValue } from "@/lib/util/async/settled";

/** The backend hears of typing and clicking at most this often. */
const INPUT_REPORT_SPACING_MS = 5000;
/** How far ahead a return is looked for - the longest window pacing spreads. */
const RETURN_HORIZON_MS = 7 * 24 * 60 * 60_000;

const readings = new SvelteMap<string, PresenceReading | null>();
let lastInputReportAt = 0;
let isAway = false;
let awayUntil: number | undefined;

/** Windows' verdict as of the last scan. An untrusted signal says nothing. */
export function isUserAway() {
  return isAway;
}

/** What an agent bills against: agents sharing it share their windows. */
export function usageAccountKey({ agent, account }: { agent: string; account: AccountUsage | null }) {
  return account?.account ?? agent;
}

function windowName({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return `${accountKey}:${windowKey}`;
}

export function presenceReadingOf({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return (
    readings.get(
      windowName({
        accountKey,
        windowKey
      })
    ) ?? null
  );
}

/** Where the user is, and what is foretold up to `until`. */
async function readPresence(until: number) {
  return await sendMessage(Command.PRESENCE_READING, { until });
}

/** Ask whether the user is away now, and until when, once a scan. */
export async function refreshUserAway() {
  const reading = await settledValue({
    promise: readPresence(Date.now() + RETURN_HORIZON_MS),
    fallback: null
  });
  isAway = reading?.isPresent === false;
  awayUntil = isAway
    ? expectedReturn({
        plan: reading?.absences ?? [],
        now: Date.now()
      })
    : undefined;
}

/** Ask where the user is for each weekly window of a reading. A failed ask
 *  leaves no reading, so pacing runs as usual. */
export async function refreshPresence({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhileHere) {
    return;
  }

  const accountKey = usageAccountKey({
    agent,
    account
  });
  for (const window of account.windows) {
    const until = usageResetTime(window.resetsAt);
    const isUnforecast = window.kind !== UsageWindowKind.enum.weekly || !Number.isFinite(until);
    if (isUnforecast) {
      continue;
    }

    readings.set(
      windowName({
        accountKey,
        windowKey: window.key
      }),
      await settledValue<PresenceReading | null>({
        promise: readPresence(until),
        fallback: null
      })
    );
  }
}

/** What is foretold ahead of an account, by its weekly windows' readings -
 *  presence is the same for all of them. Empty without one. */
function forecastOf({ accountKey, account }: { accountKey: string; account: AccountUsage }) {
  for (const window of account.windows) {
    const reading = presenceReadingOf({
      accountKey,
      windowKey: window.key
    });
    if (reading !== null) {
      return reading.absences;
    }
  }

  return [];
}

/** `account` as pacing should spread it: every window knowing when an away user
 *  is expected back, and the forecast when "work more while I'm here" is on. */
export function withForecast({ agent, account }: { agent: string; account: AccountUsage }) {
  const marked = {
    ...account,
    windows: account.windows.map(window => ({
      ...window,
      awayUntil
    }))
  };
  return withAbsences({
    agent,
    account: marked
  });
}

function withAbsences({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhileHere) {
    return account;
  }

  const absences = forecastOf({
    accountKey: usageAccountKey({
      agent,
      account
    }),
    account
  });
  return {
    ...account,
    windows: account.windows.map(window => ({
      ...window,
      absences
    }))
  };
}

async function sendUserInput() {
  await settledValue({
    promise: sendMessage(Command.PRESENCE_USER_INPUT),
    fallback: undefined
  });
}

/** The user typed or clicked in this window - what the backend holds Windows'
 *  "away" against. Only the user's own events count. */
export async function noteUserInput(event: Event) {
  const now = Date.now();
  const isWorthTelling = event.isTrusted && now - lastInputReportAt >= INPUT_REPORT_SPACING_MS;
  if (!isWorthTelling) {
    return;
  }

  lastInputReportAt = now;
  await sendUserInput();
}
