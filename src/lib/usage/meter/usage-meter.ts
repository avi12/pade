// The usage meter's view logic, kept pure so the trigger, the details panel and
// the meter itself all read it from one place (usage-groups.ts builds the data).

import {
  type AccountReading,
  type AccountUsage,
  type NoReading,
  NoReadingReason,
  UsageWindowKind
} from "@/lib/types/usage";
import { Severity } from "@/lib/ui/severity";
import { worstLimit } from "@/lib/usage/groups/limit-ranking";
import { usageResetTime } from "@/lib/usage/groups/reset-time";
import type { AgentGroup, Limit } from "@/lib/usage/groups/usage-model";
import { limitKey, type SeveritySlice } from "@/lib/usage/groups/usage-spotlight";

/** How many per-agent pills the trigger shows before collapsing the rest into a
 *  trailing "+N" overflow chip. Every agent renders as a pill - a single agent
 *  still shows its full per-window breakdown, never a compacted chip. */
const MAX_TRIGGER_PILLS = 2;

export const USAGE_MENU_ID = "usage-menu";
export const USAGE_MENU_ANCHOR = "--usage-anchor";
export const USAGE_PANEL_LABEL = "Usage details";

/** What a reading shows when there is nothing to read: no agents, an agent
 *  without limits, a spotlight whose reset time is unknown or already past. */
export const NO_READING = "-";
const USAGE_WORD = "usage";

/** The `.severity` modifier each level paints with; a normal level takes none. */
const SEVERITY_CLASS: Record<Severity, string | undefined> = {
  [Severity.NORMAL]: undefined,
  [Severity.WARNING]: Severity.WARNING,
  [Severity.CRITICAL]: Severity.CRITICAL
};

export function severityClass(level: Severity | null | undefined) {
  if (!level) {
    return undefined;
  }

  return SEVERITY_CLASS[level];
}

/** An agent paints with its worst limit's severity. */
export function groupSeverityClass(group: AgentGroup) {
  return severityClass(worstLimit(group.limits)?.level);
}

/** The agents that get a pill of their own in the trigger. */
export function triggerPillGroups(groups: readonly AgentGroup[]) {
  return groups.slice(0, MAX_TRIGGER_PILLS);
}

/** How many agents fold into the trigger's "+N" chip. */
export function overflowCount(groups: readonly AgentGroup[]) {
  return Math.max(0, groups.length - MAX_TRIGGER_PILLS);
}

/** The "+N" chip's severity dot: red if any agent is critical, amber if any is
 *  near its cap, else no dot. */
export function overflowLevel(groups: readonly AgentGroup[]) {
  const levels = new Set(groups.map(group => worstLimit(group.limits)?.level));
  if (levels.has(Severity.CRITICAL)) {
    return Severity.CRITICAL;
  }

  if (levels.has(Severity.WARNING)) {
    return Severity.WARNING;
  }

  return null;
}

/** Agents that actually carry a severity - the distribution bar's denominator,
 *  so its segments fill it exactly (unknown agents have no severity to plot). */
export function measuredAgentCount(slices: readonly SeveritySlice[]) {
  let total = 0;
  for (const slice of slices) {
    total += slice.count;
  }

  return total;
}

export function usageAriaLabel(groups: readonly AgentGroup[]) {
  if (groups.length === 0) {
    return USAGE_PANEL_LABEL;
  }

  const readings = groups.map(
    group =>
      `${group.name} ${group.limits.map(limit => `${limit.label} ${limit.reading} ${limit.boost}`.trim()).join(", ")}`
  );
  return `Usage - ${readings.join("; ")}`;
}

/** Whether a limit is among those that just started over, so its number flashes. */
export function isJustReset({
  justReset,
  agentId,
  limit
}: {
  justReset: ReadonlySet<string>;
  agentId: string;
  limit: Limit;
}) {
  return justReset.has(
    limitKey({
      agentId,
      limit
    })
  );
}

interface ResetBoundary {
  /** The raw `resetsAt` value - the boundary's identity, so it refreshes once. */
  value: string;
  time: number;
}

/** The reset boundaries the accounts' windows cross: one already passed that has
 *  not been refreshed for yet, and the soonest still ahead. */
export function pendingResetBoundaries({
  accounts,
  refreshed,
  now
}: {
  accounts: ReadonlyMap<string, AccountUsage | null>;
  refreshed: ReadonlySet<string>;
  now: number;
}) {
  const boundaries: ResetBoundary[] = [];
  for (const account of accounts.values()) {
    for (const window of account?.windows ?? []) {
      const time = usageResetTime(window.resetsAt);
      if (!window.resetsAt) {
        continue;
      }

      const isTimeFinite = Number.isFinite(time);
      if (isTimeFinite) {
        boundaries.push({
          value: window.resetsAt,
          time
        });
      }
    }
  }

  const expired = boundaries.find(boundary => boundary.time <= now && !refreshed.has(boundary.value));
  const next = boundaries.filter(boundary => boundary.time > now).sort((first, second) => first.time - second.time)[0];
  return {
    expired,
    next
  };
}

/** How long a meter keeps showing an agent's last real reading while its usage
 *  endpoint refuses to answer (a rate limit, a network blip) - long enough to
 *  ride out a refusal, short enough that a reading never passes for current. */
export const KEEP_LAST_READING_MS = 60 * 60_000;

/** One agent's last real reading and when it arrived. */
export interface KeptReading {
  account: AccountUsage;
  at: number;
}

/** The accounts to show for a fresh round of readings: a real reading replaces
 *  the kept one; a failed one (null) falls back to the last real reading while
 *  it is younger than KEEP_LAST_READING_MS, so a refused request no longer
 *  blanks the meter. Returns the accounts and the updated kept readings. */
export function withLastGoodReadings({
  fresh,
  kept,
  now
}: {
  fresh: ReadonlyMap<string, AccountUsage | null>;
  kept: ReadonlyMap<string, KeptReading>;
  now: number;
}) {
  const accounts = new Map<string, AccountUsage | null>();
  const nextKept = new Map(kept);
  for (const [agentId, account] of fresh) {
    if (account !== null) {
      nextKept.set(agentId, {
        account,
        at: now
      });
      accounts.set(agentId, account);
      continue;
    }

    const last = kept.get(agentId);
    const isLastFresh = last !== undefined && now - last.at <= KEEP_LAST_READING_MS;
    accounts.set(agentId, isLastFresh ? last.account : null);
  }

  return {
    accounts,
    kept: nextKept
  };
}

/** Why each agent's latest ask brought no reading, by agent id - the agents
 *  whose reading said, from one round of account readings (a failed IPC call
 *  arrives as `null` and says nothing). */
export function noReadingsOf(readings: Iterable<readonly [string, AccountReading | null]>) {
  const noReadings = new Map<string, NoReading>();
  for (const [agentId, reading] of readings) {
    if (reading?.noReading) {
      noReadings.set(agentId, reading.noReading);
    }
  }

  return noReadings;
}

/** What an agent without a reading shows in place of its limits, and what its
 *  hover tells the user to do - a short state ("Run to refresh") beside the
 *  fix ("Start codex once - it renews its sign-in as it runs"). `isState` marks a named
 *  state the user can act on, as opposed to an agent with no usage source,
 *  which says so quietly. `null` when the backend didn't say why, which
 *  leaves the bare dash. */
export function noReadingFace(group: AgentGroup) {
  if (!group.noReading) {
    return null;
  }

  const { reason, signInCommand } = group.noReading;
  if (reason === NoReadingReason.enum.no_source) {
    return {
      label: "Not shared",
      hint: `${group.name} doesn't share its usage`,
      isState: false
    };
  }

  if (reason === NoReadingReason.enum.unreachable) {
    return {
      label: "No answer",
      hint: `${group.name}'s usage service isn't answering - trying again in a few minutes`,
      isState: true
    };
  }

  const cli = signInCommand ?? group.name;
  if (reason === NoReadingReason.enum.signed_out) {
    return {
      label: "Signed out",
      hint: `Run ${cli} to sign in`,
      isState: true
    };
  }

  // The agent renews its own sign-in whenever it runs (PADE never refreshes a
  // vendor token), so a lapsed one only means it hasn't run in a while.
  return {
    label: "Run to refresh",
    hint: `Start ${cli} once - it renews its sign-in as it runs`,
    isState: true
  };
}

/** The caption beside an agent's name in the details panel: its plan, or -
 *  with no reading - why not and what to do about it. */
export function planCaption(group: AgentGroup) {
  if (group.plan) {
    return group.plan;
  }

  const face = noReadingFace(group);
  if (!face) {
    return "usage not available locally";
  }

  return face.isState ? `${face.label} · ${face.hint}` : face.hint;
}

/** A limit's spoken name: its label, with "usage" after a window's
 *  ("Weekly usage") but not after one already saying it ("Extra usage") or a
 *  named feature cap ("Premium interactions"). */
function limitName(limit: Limit) {
  const isNamedCap = limit.kind === UsageWindowKind.enum.opaque;
  const hasUsageMention = limit.label.toLowerCase().includes(USAGE_WORD);
  const name = isNamedCap || hasUsageMention ? limit.label : `${limit.label} ${USAGE_WORD}`;
  return limit.sub ? `${name} (${limit.sub})` : name;
}

/** What a compact limit stack's hover names, since the stack shows only a
 *  letter: the limit, its reading, and when it resets. */
export function limitTooltip(limit: Limit) {
  const reading = `${limitName(limit)}: ${limit.reading}`;
  return limit.reset ? `${reading}, resets ${limit.reset}` : reading;
}
