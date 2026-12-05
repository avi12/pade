// The newest presence reading for each weekly window, one store for pacing and
// the pacing card. Read only while "work more while I'm here" is on.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { prefs } from "@/lib/settings/settings.svelte";
import type { PresenceReading } from "@/lib/types/presence";
import type { AccountUsage } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import { DEFAULT_PRESENCE_BOOST_PERCENTAGE, withPresenceBoost } from "@/lib/usage/pacing/presence/presence-boost";
import { settledValue } from "@/lib/util/async/settled";

/** The backend hears of typing and clicking at most this often. */
const INPUT_REPORT_SPACING_MS = 5000;

const readings = new SvelteMap<string, PresenceReading | null>();
let lastInputReportAt = 0;

function windowName({ agent, windowKey }: { agent: string; windowKey: string }) {
  return `${agent}:${windowKey}`;
}

export function presenceBoostPercentage() {
  return prefs.presenceBoostPercentage ?? DEFAULT_PRESENCE_BOOST_PERCENTAGE;
}

export function presenceReadingOf({ agent, windowKey }: { agent: string; windowKey: string }) {
  return (
    readings.get(
      windowName({
        agent,
        windowKey
      })
    ) ?? null
  );
}

/** Ask where the user is for each weekly window of a reading. A failed ask
 *  leaves no reading, so pacing runs as usual. */
export async function refreshPresence({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhilePresent) {
    return;
  }

  for (const window of account.windows) {
    const until = usageResetTime(window.resetsAt);
    const isUnboostable = window.kind !== "weekly" || !Number.isFinite(until);
    if (isUnboostable) {
      continue;
    }

    readings.set(
      windowName({
        agent,
        windowKey: window.key
      }),
      await settledValue<PresenceReading | null>({
        promise: sendMessage(Command.PRESENCE_READING, { until }),
        fallback: null
      })
    );
  }
}

/** `account` as pacing should spread it, the boost on its weekly windows. */
export function boostedByPresence({ agent, account }: { agent: string; account: AccountUsage }) {
  if (!prefs.workMoreWhilePresent) {
    return account;
  }

  return withPresenceBoost({
    account,
    boostPercentage: presenceBoostPercentage(),
    readingOf: windowKey =>
      presenceReadingOf({
        agent,
        windowKey
      })
  });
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
