// "Work more while I'm here": the weekly window may spend faster while the user
// is at the computer and correspondingly slower while they are away.
//
//     multiplier = (1 + boost * present now) / (1 + boost * share still ahead)
//
// Over the rest of the window it averages out to 1, so the weekly total and
// target stay as they are. Windows' verdict on presence and the learned share of
// each hour of the week come from the backend (src-tauri/src/presence); while it
// doesn't believe the signal, the multiplier is 1 and pacing runs as usual.

import type { PresenceReading } from "@/lib/types/presence";
import { PresenceDistrust, PresenceSignal } from "@/lib/types/presence";
import type { AccountUsage } from "@/lib/types/usage";
import { formatPercent } from "@/lib/util/format";
import { z } from "@/lib/zod";

export const MINIMUM_PRESENCE_BOOST_PERCENTAGE = 5;
export const MAXIMUM_PRESENCE_BOOST_PERCENTAGE = 30;
export const DEFAULT_PRESENCE_BOOST_PERCENTAGE = 30;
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
  const presentNow = reading.isPresent ? 1 : 0;
  return (1 + boost * presentNow) / (1 + boost * reading.expectedShare);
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
      isPresent: true
    },
    boostPercentage
  });
  return rate > (hasBeenTooHigh ? allowance : allowance * boosted);
}

/** What the pacing card says the boost is doing right now. */
export function presenceStatus({
  reading,
  boostPercentage,
  isTooHigh = false
}: {
  reading: PresenceReading | null;
  boostPercentage: number;
  isTooHigh?: boolean;
}) {
  if (reading === null) {
    return "No weekly limit read yet";
  }

  if (reading.signal === PresenceSignal.enum.fallback) {
    return `${FALLBACK_REASONS[reading.reason]}, so pacing runs as usual`;
  }

  if (isTooHigh) {
    return "Your pace is too high for the boost, so pacing runs as usual";
  }

  const multiplier = presenceMultiplier({
    reading,
    boostPercentage
  });
  const change = formatPercent(Math.round(Math.abs(multiplier - 1) * FULL_PERCENTAGE));
  return reading.isPresent ? `You're here: +${change} pace` : `You're away: ${change} slower`;
}
