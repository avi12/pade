// The newest presence reading for each weekly window, one store for pacing and
// the pacing card. Read only while "work more while I'm away" is on.

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { prefs } from "@/lib/settings/settings.svelte";
import type { PresenceReading } from "@/lib/types/presence";
import type { AccountUsage } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { MINIMUM_PLANNED_ABSENCE_MS } from "@/lib/usage/pacing/engine/absence-plan";
import { maySpendOf } from "@/lib/usage/pacing/engine/usage-pace";
import type { RateOf } from "@/lib/usage/pacing/engine/usage-pace";
import {
  DEFAULT_PRESENCE_BOOST_PERCENTAGE,
  isPaceTooHigh,
  plannedAbsences,
  withPresenceBoost
} from "@/lib/usage/pacing/presence/presence-boost";
import { settledValue } from "@/lib/util/async/settled";

/** The backend hears of typing and clicking at most this often. */
const INPUT_REPORT_SPACING_MS = 5000;

const readings = new SvelteMap<string, PresenceReading | null>();
/** Each window's last measured pace, for the card to say what applies. */
const rates = new SvelteMap<string, number>();
/** The windows whose pace is too high for the boost right now. */
const tooFast = new SvelteSet<string>();
let lastInputReportAt = 0;

/** What an agent bills against: agents sharing it share their windows. */
export function usageAccountKey({ agent, account }: { agent: string; account: AccountUsage | null }) {
  return account?.account ?? agent;
}

function windowName({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return `${accountKey}:${windowKey}`;
}

export function presenceBoostPercentage() {
  return prefs.presenceBoostPercentage ?? DEFAULT_PRESENCE_BOOST_PERCENTAGE;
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

/** Where the user is, and what the calendar knows up to `until`. */
export async function readPresence(until: number) {
  return await sendMessage(Command.PRESENCE_READING, {
    until,
    shortestAbsence: MINIMUM_PLANNED_ABSENCE_MS
  });
}

/** Ask where the user is for each weekly window of a reading. A failed ask
 *  leaves no reading, so pacing runs as usual. */
export async function refreshPresence({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhileAway) {
    return;
  }

  const accountKey = usageAccountKey({
    agent,
    account
  });
  for (const window of account.windows) {
    const until = usageResetTime(window.resetsAt);
    const isUnboostable = window.kind !== "weekly" || !Number.isFinite(until);
    if (isUnboostable) {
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

export function isBoostTooFast({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return tooFast.has(
    windowName({
      accountKey,
      windowKey
    })
  );
}

/** A window's last measured pace, or null before one. */
export function paceRateOf({ accountKey, windowKey }: { accountKey: string; windowKey: string }) {
  return (
    rates.get(
      windowName({
        accountKey,
        windowKey
      })
    ) ?? null
  );
}

/** Hold each weekly window's measured pace against what it may spend, and take
 *  the boost off one the pace is too high for. */
export function judgeBoostFit({
  accountKey,
  account,
  rateOf
}: {
  accountKey: string;
  account: AccountUsage;
  rateOf: RateOf;
}) {
  const now = Date.now();
  for (const window of account.windows) {
    const name = windowName({
      accountKey,
      windowKey: window.key
    });
    const reading = readings.get(name) ?? null;
    const rate = rateOf(window);
    if (rate !== null) {
      rates.set(name, rate);
    }

    const allowance =
      rate === null
        ? null
        : maySpendOf({
            window,
            rate,
            now
          });
    const isUnjudged = window.kind !== "weekly" || reading === null || rate === null || allowance === null;
    if (isUnjudged) {
      continue;
    }

    const isTooHigh = isPaceTooHigh({
      hasBeenTooHigh: tooFast.has(name),
      rate,
      allowance,
      reading,
      boostPercentage: presenceBoostPercentage()
    });
    if (isTooHigh) {
      tooFast.add(name);
    } else {
      tooFast.delete(name);
    }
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
      return plannedAbsences({
        reading,
        now: Date.now()
      });
    }
  }

  return [];
}

/** `account` as pacing should spread it: the boost on its weekly windows, and
 *  the forecast on every window. */
export function boostedByPresence({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhileAway) {
    return account;
  }

  const accountKey = usageAccountKey({
    agent,
    account
  });
  const boosted = withPresenceBoost({
    account,
    boostPercentage: presenceBoostPercentage(),
    readingOf: windowKey =>
      isBoostTooFast({
        accountKey,
        windowKey
      })
        ? null
        : presenceReadingOf({
            accountKey,
            windowKey
          })
  });
  const absences = forecastOf({
    accountKey,
    account
  });
  return {
    ...boosted,
    windows: boosted.windows.map(window => ({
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
