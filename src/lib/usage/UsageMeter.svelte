<script lang="ts">
  import { AgentId } from "@/lib/agent/agent-id";
  import {
    accountNoReadings,
    readingTime,
    refreshAccountReadings,
    shownAccountReadings,
    trackAccountReadings
  } from "@/lib/stores/usage/accountReadings.svelte";
  import { limitResetOffers, refreshLimitResetOffers } from "@/lib/stores/usage/limitReset.svelte";
  import type { AgentSession } from "@/lib/types/agent";
  import { buildGroups } from "@/lib/usage/groups/usage-groups";
  import { justResetLimits, limitPercentages } from "@/lib/usage/groups/usage-spotlight";
  import LimitResetConfirm from "@/lib/usage/limit-reset/LimitResetConfirm.svelte";
  import UsagePanel from "@/lib/usage/meter/UsagePanel.svelte";
  import UsageTrigger from "@/lib/usage/meter/UsageTrigger.svelte";
  import { untrack } from "svelte";

  // The running agent sessions - one usage group per distinct coding agent among
  // them is derived below (the shell's windowSessions owns the list; the shell fallback and
  // terminal-editor sessions are filtered out in `buildGroups`).
  const { agent, sessions }: {
    /** The active session's agent id, whose account the panel's pacing reads. */
    agent: string;
    sessions: AgentSession[];
  } = $props();

  // Live account usage per agent (mirrors claude.ai / `claude /usage` and Codex's
  // own limits), read and kept fresh by the account readings store while the
  // meter is up; the meter only shows it.
  trackAccountReadings(() => [...new Set(sessions.map(session => session.agent.id))]);
  const accounts = $derived(shownAccountReadings());

  // One group per distinct running agent, worst-first (see usage-groups.ts). Each
  // agent carries its real limits when its account resolved; an agent with no
  // local usage signal is "unknown".
  const groups = $derived(
    buildGroups({
      accounts,
      noReadings: accountNoReadings(),
      sessions,
      now: readingTime()
    })
  );

  // Each new Claude usage reading re-checks the free reset, so the offer follows
  // the meter's own refresh instead of keeping a timer of its own.
  const claudeAccount = $derived(accounts.get(AgentId.CLAUDE));
  $effect(() => {
    if (claudeAccount === undefined) {
      return;
    }

    untrack(refreshLimitResetOffers);
  });

  // Limits that just started over - on schedule or by a spent free reset - so
  // their numbers can flash. Compared reading to reading; the set is replaced on
  // every new reading, which also clears it for the next reset of the same limit.
  let justReset = $state<ReadonlySet<string>>(new Set());
  let previousPercentages = new Map<string, number>();
  $effect(() => {
    const current = limitPercentages(groups);
    justReset = justResetLimits({
      previous: previousPercentages,
      current
    });
    previousPercentages = current;
  });
</script>

<span class="usage-wrap menu-host">
  <UsageTrigger {groups} {justReset} resetOffers={limitResetOffers()} />

  <UsagePanel {agent} {groups} {justReset} />

  <LimitResetConfirm
    onreset={refreshAccountReadings}
  />
</span>

<style>
  .usage-wrap {
    position: relative;
    flex-shrink: 0;
  }

  /* The meter's shared visual language, reaching into the trigger and the panel
     at zero specificity (`:where`) so a part's own rule still wins.

     Severity color: the level class sets --severity-color (and a faint
     --severity-wash tint for warn/crit) once, and every bar / number / row just
     reads it. A normal level reads in the context gauge's "fine" colour, not
     the primary: a palette's primary can be its alarm red (Cyberpunk by day),
     and a reading with room to spare must never look like danger.
     --severity-wash stays unset at "normal" - there is no wash for fine. */
  :where(.usage-wrap) :global(.severity) {
    --severity-color: var(--context-ok);
  }

  :where(.usage-wrap) :global(.severity.warning) {
    --severity-color: var(--warning);
    --severity-wash: var(--warning-wash);
  }

  :where(.usage-wrap) :global(.severity.critical) {
    --severity-color: var(--critical);
    --severity-wash: var(--critical-wash);
  }

  /* A limit that just started over - its scheduled reset, or a free reset spent
     on it - flashes once: the number pops while a primary wash fades behind it,
     so a sudden drop to 0% reads as a refill rather than a glitch. */
  :where(.usage-wrap) :global(.just-reset) {
    animation: limit-refill 900ms var(--ease) both;
  }

  @keyframes limit-refill {
    0% {
      background-color: transparent;
      scale: 1;
    }

    25% {
      background-color: color-mix(in oklch, var(--primary) 38%, transparent);
      scale: 1.2;
    }

    100% {
      background-color: transparent;
      scale: 1;
    }
  }
</style>
