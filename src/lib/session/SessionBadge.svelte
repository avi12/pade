<script lang="ts">
  import type { SessionStatus } from "@/lib/types/agent";

  // Reusable across the terminal session and, later, every node in the agent
  // tree - one place defines how a session's state looks and reads.
  const { status, label, pausedNote }: {
    status: SessionStatus;
    label?: string;
    /** Set while usage pacing has paused the session: said in place of its
     *  status, so a pause never reads as done and waiting on you. */
    pausedNote?: string;
  } = $props();

  const STATUS_TEXT: Record<SessionStatus, string> = {
    starting: "Starting…",
    working: "Working",
    ready: "Ready - waiting for you",
    exited: "Done - session ended"
  };
</script>

<!-- <output> carries role="status" + aria-live="polite" natively (rule 7). -->
<output class="badge {status}" class:paused={pausedNote !== undefined}>
  <span class="dot"></span>
  {#if label}
    <span class="label">{label}</span>
  {/if}
  <span class="state">{pausedNote ?? STATUS_TEXT[status]}</span>
</output>

<style>
  /* Nested CSS (rule 8): a component's rules live together, mirroring markup. */
  .badge {
    display: inline-flex;
    gap: 10px;
    align-items: center;
    color: var(--on-surface-variant);
    font-size: 0.75rem;

    .label {
      color: var(--on-surface);
      font-family: var(--font-monospace);
      font-weight: 700;
      font-size: 0.8125rem;

      :global(:root[data-palette="cyberpunk"]) & {
        letter-spacing: 0.02em;
      }
    }

    /* The state phrase is 600-weight in every state (canon); each status
       colors it via its own rule below. */
    .state {
      font-weight: 600;
    }

    .dot {
      flex: none;
      block-size: 9px;
      inline-size: 9px;
      border-radius: var(--radius-full);
      background: var(--on-surface-variant);

      /* The design's pane head marks status with a smaller square. */
      :global(:root[data-palette="cyberpunk"]) & {
        block-size: 6px;
        inline-size: 6px;
      }
    }

    /* Working: primary dot, dim-flashing (shared global @keyframes pulse) -
       the agent is busy. Ready: a tertiary dot, steady, with a soft halo -
       the "done, waiting for you" signal. Exited: neutral. Starting inherits
       the neutral dot above. */
    &.working .dot {
      background: var(--primary);
      animation: pulse 1100ms var(--ease) infinite;
    }

    &.working .state {
      color: var(--primary);

      /* Cyberpunk at night: a lit value glows. */
      :global(:root[data-palette="cyberpunk"][data-theme="dark"]) & {
        text-shadow: var(--cyber-glow);
      }
    }

    &.ready .dot {
      background: var(--tertiary);
      box-shadow: 0 0 0 4px var(--tertiary-wash);
    }

    &.ready .state {
      color: var(--tertiary);
    }

    &.exited .dot {
      background: var(--on-surface-variant);
    }

    /* Paused by usage pacing: a steady warning dot and its note, whatever
       the agent's own status - it continues on its own. */
    &.paused .dot {
      background: var(--warning);
      box-shadow: none;
      animation: none;
    }

    &.paused .state {
      color: var(--warning);
      text-shadow: none;
    }
  }
</style>
