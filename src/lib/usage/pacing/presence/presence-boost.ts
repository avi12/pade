// "Work more while I'm away": the weekly window may spend faster while the user
// is away (Windows says inactive, or the session is locked) and correspondingly
// slower while they are at the computer.
//
//     multiplier = (1 + boost * away now) / (1 + boost * away share still ahead)
//
// Over the rest of the window it averages out to 1, so the weekly total and
// target stay as they are. Windows' verdict on presence and the learned share of
// each hour of the week come from the backend (src-tauri/src/presence); while it
// doesn't believe the signal, the multiplier is 1 and pacing runs as usual.

import type { PresenceReading } from "@/lib/types/presence";
import { PresenceDistrust, PresenceSignal } from "@/lib/types/presence";
import type { AccountUsage } from "@/lib/types/usage";
import { spokenTime } from "@/lib/usage/pacing/engine/pacing-policy";
import { BoostBar } from "@/lib/usage/pacing/engine/usage-pace";
import type { presenceEffect } from "@/lib/usage/pacing/engine/usage-pace";
import { formatPercent } from "@/lib/util/format";
import { z } from "@/lib/zod";

export const MINIMUM_PRESENCE_BOOST_PERCENTAGE = 5;
export const MAXIMUM_PRESENCE_BOOST_PERCENTAGE = 50;
export const DEFAULT_PRESENCE_BOOST_PERCENTAGE = 50;
const FULL_PERCENTAGE = 100;

export const PresenceBoostPercentage = z.coerce
  .number()
  .int()
  .min(MINIMUM_PRESENCE_BOOST_PERCENTAGE)
  .max(MAXIMUM_PRESENCE_BOOST_PERCENTAGE);

const FALLBACK_REASONS: Record<PresenceDistrust, string> = {
  [PresenceDistrust.enum.notRegistered]: "Windows won't report whether you're here",
  [PresenceDistrust.enum.noSignal]: "Windows hasn't said whether you're here yet",
  [PresenceDistrust.enum.neverAway]: "Windows can't tell when you're away",
  [PresenceDistrust.enum.contradicted]: "Windows said you were away while you were typing"
};

/** How much faster (above 1) or slower (below 1) a weekly window may spend now. */
export function presenceMultiplier({
  reading,
  boostPercentage
}: {
  reading: PresenceReading | null;
  boostPercentage: number;
}) {
  if (reading?.signal !== PresenceSignal.enum.trusted) {
    return 1;
  }

  const boost = boostPercentage / FULL_PERCENTAGE;
  const awayNow = reading.isPresent ? 0 : 1;
  // The backend learns the share of time the user is here; away is the rest.
  const awayShareAhead = 1 - reading.expectedShare;
  return (1 + boost * awayNow) / (1 + boost * awayShareAhead);
}

/** A reading with each weekly window carrying its multiplier, for pacing. */
export function withPresenceBoost({
  account,
  boostPercentage,
  readingOf
}: {
  account: AccountUsage;
  boostPercentage: number;
  readingOf: (windowKey: string) => PresenceReading | null;
}) {
  return {
    ...account,
    windows: account.windows.map(window =>
      window.kind === "weekly"
        ? {
            ...window,
            presenceMultiplier: presenceMultiplier({
              reading: readingOf(window.key),
              boostPercentage
            })
          }
        : window
    )
  };
}

/** Whether the pace is too high for the boost. Past even the boosted allowance
 *  the window goes back to the ordinary even spread, and stays there until the
 *  pace fits the unboosted one again - the gap between those two edges is what
 *  keeps it from flapping. */
export function isPaceTooHigh({
  hasBeenTooHigh,
  rate,
  allowance,
  reading,
  boostPercentage
}: {
  hasBeenTooHigh: boolean;
  rate: number;
  /** What the window may spend without the boost, in the rate's units. */
  allowance: number;
  reading: PresenceReading;
  boostPercentage: number;
}) {
  if (reading.signal !== PresenceSignal.enum.trusted) {
    return false;
  }

  const boosted = presenceMultiplier({
    reading: {
      ...reading,
      isPresent: false
    },
    boostPercentage
  });
  return rate > (hasBeenTooHigh ? allowance : allowance * boosted);
}

const BARRED_REASONS: Record<BoostBar, string> = {
  [BoostBar.LAST_STRETCH]: "Close to the reset",
  [BoostBar.RATIONED]: "This week is down to its last percent",
  [BoostBar.HEADROOM]: "Past your weekly target"
};

/** What the pacing card says the boost is doing right now. A percentage shows
 *  only while one really applies. */
export function presenceStatus({
  reading,
  effect,
  isTooHigh = false,
  spreadUntil = null
}: {
  reading: PresenceReading | null;
  /** What the multiplier does to the weekly window (`presenceEffect`). */
  effect: ReturnType<typeof presenceEffect> | null;
  isTooHigh?: boolean;
  /** The end of the event work is being spread over. */
  spreadUntil?: number | null;
}) {
  if (spreadUntil !== null) {
    const time = spokenTime({
      time: spreadUntil,
      now: Date.now()
    });
    return `Spreading work over your event until ${time}`;
  }

  if (reading === null || effect === null) {
    return "No weekly limit read yet";
  }

  if (reading.signal === PresenceSignal.enum.fallback) {
    return `${FALLBACK_REASONS[reading.reason]}, so pacing runs as usual`;
  }

  if (isTooHigh) {
    return "Your pace is too high for the boost, so pacing runs as usual";
  }

  if (effect.bar !== null) {
    return `${BARRED_REASONS[effect.bar]}, so pacing runs as usual`;
  }

  const percentage = Math.round(Math.abs(effect.multiplier - 1) * FULL_PERCENTAGE);
  if (percentage === 0) {
    return "No pace change right now";
  }

  const change = formatPercent(percentage);
  return reading.isPresent ? `You're here: ${change} slower` : `You're away: +${change} pace`;
}
