// The windows usage pacing watches, by name: which of an account's windows are
// paced, when the last of them resets, and what a person calls each one.

import { PacedWindowKind } from "@/lib/types/pacing";
import type { AccountUsage, UsageWindowKind } from "@/lib/types/usage";
import { usageResetTime } from "@/lib/usage/groups/reset-time";

/** What a person calls each paced window. A window of another kind (a
 *  per-model cap, extra usage) is never paced. */
const PACED_WINDOW_NAMES: Record<PacedWindowKind, string> = {
  [PacedWindowKind.enum.session]: "session",
  [PacedWindowKind.enum.weekly]: "weekly"
};

/** The paced kind a window is, or null for a window pacing never watches. */
export function pacedKind(kind: UsageWindowKind) {
  const parsed = PacedWindowKind.safeParse(kind);
  return parsed.success ? parsed.data : null;
}

/** The paced windows an account reports, in the enum's order - a plan without
 *  a session limit (Claude Ultra) reports only its weekly one. Every paced
 *  window while there is no reading, since nothing says which the plan has. */
export function reportedPacedKinds(account: AccountUsage | null) {
  if (account === null) {
    return PacedWindowKind.options;
  }

  const reported = new Set(account.windows.map(window => pacedKind(window.kind)));
  return PacedWindowKind.options.filter(kind => reported.has(kind));
}

/** When the last of an account's paced windows resets - how long "Skip this
 *  window" holds when no verdict names the window. Null with none known. */
export function lastPacedReset(account: AccountUsage | null) {
  let last: number | null = null;
  for (const window of account?.windows ?? []) {
    const resetAt = usageResetTime(window.resetsAt);
    const isLaterPacedReset =
      pacedKind(window.kind) !== null && Number.isFinite(resetAt) && (last === null || resetAt > last);
    if (isLaterPacedReset) {
      last = resetAt;
    }
  }

  return last;
}

export function windowName(kind: UsageWindowKind) {
  const paced = pacedKind(kind);
  return paced === null ? kind : PACED_WINDOW_NAMES[paced];
}
