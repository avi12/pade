// Who plans an account round: which window reports are still current, and the
// one window among them that leads.

import type { WindowReport } from "@/lib/usage/pacing/engine/round/account-round-messages";

const REPORT_LIFETIME_POLLS = 2.5;

/** A window's report counts this long - a couple of its scans - so a window
 *  that closed without a goodbye stops leading and stops being planned for. */
export function reportLifetime(pollMs: number) {
  return REPORT_LIFETIME_POLLS * pollMs;
}

/** The reports still current at `now`. */
export function freshReports({
  reports,
  now,
  lifetimeMs
}: {
  reports: Iterable<WindowReport>;
  now: number;
  lifetimeMs: number;
}) {
  return [...reports].filter(report => now - report.at <= lifetimeMs);
}

/** The window that plans the round: the first label among the reporting ones. */
export function roundLeader(reports: readonly Pick<WindowReport, "label">[]) {
  return reports.map(report => report.label).toSorted()[0] ?? null;
}
