<script lang="ts">
  // The model + effort menu a tab's model tag opens. Models come from the
  // agent's own catalog; the effort row runs the shown model's own ladder in
  // chips in the colours the tab tints its name, so menu and tag read alike. A pick
  // goes to `onchoose`, which applies it the moment the agent can take it (see
  // stores/modelSwitch).

  import EffortPicker from "@/lib/model/menu/EffortPicker.svelte";
  import ModelLockToggle from "@/lib/model/menu/ModelLockToggle.svelte";
  import ModelPicker from "@/lib/model/menu/ModelPicker.svelte";
  import { modelDisplayName } from "@/lib/model/model-display-name";
  import { modelLabel } from "@/lib/model/model-label";
  import { sessionModel } from "@/lib/stores/agent/context.svelte";
  import { modelOption, modelOptions } from "@/lib/stores/model/modelOptions.svelte";
  import { pendingModelSwitch, SwitchWait } from "@/lib/stores/model/modelSwitch.svelte";
  import type { AgentSession, ModelChoice } from "@/lib/types/agent";

  const { session, onchoose, onlock }: {
    session: AgentSession;
    onchoose: (choice: ModelChoice) => Promise<void>;
    /** Lock the session's model and effort against usage pacing, or unlock it. */
    onlock: (isLocked: boolean) => Promise<void>;
  } = $props();

  const WAITING_FOR_NOTES: Record<SwitchWait, string> = {
    [SwitchWait.APPLYING]: "applying…",
    [SwitchWait.QUIET]: "resumes on it once the agent is idle",
    [SwitchWait.SUCCESSOR]: "the session taking over from the handoff starts on it"
  };

  const running = $derived(sessionModel(session.id));
  const pending = $derived(pendingModelSwitch(session.id));
  const options = $derived(modelOptions(session.agent.command));
  // What the menu shows as current: a pick not yet applied, else what runs.
  const shownModel = $derived(pending?.choice.model ?? running?.id ?? null);
  const shownEffort = $derived(pending?.choice.effort ?? running?.effort ?? null);
  const shownOption = $derived.by(() => {
    if (shownModel === null) {
      return undefined;
    }

    return modelOption({
      command: session.agent.command,
      model: shownModel
    });
  });
  const currentModelId = $derived(shownOption?.id ?? null);
  const effortLadder = $derived(shownOption?.efforts ?? []);
  const recommendedEffort = $derived(shownOption?.recommendedEffort ?? null);
  const pendingNote = $derived.by(() => {
    if (pending === null) {
      return null;
    }

    const shown = modelLabel({
      name: modelDisplayName({
        command: session.agent.command,
        model: shownModel ?? ""
      }),
      effort: shownEffort
    });
    return `${shown} - ${WAITING_FOR_NOTES[pending.waitingFor]}`;
  });
</script>

<section class="model-menu-body">
  <header class="menu-separator">{session.agent.label} · model</header>
  {#if options.length === 0}
    <p class="note">No model list from {session.agent.label} yet</p>
  {:else}
    <ModelPicker current={currentModelId} onpick={async model => await onchoose({ model })} {options} />
  {/if}

  {#if effortLadder.length > 0}
    <header class="menu-separator">Effort</header>
    <EffortPicker
      current={shownEffort}
      efforts={effortLadder}
      onpick={async effort => await onchoose({ effort })}
      recommended={recommendedEffort}
    />
  {/if}

  {#if pendingNote !== null}
    <p class="note pending">{pendingNote}</p>
  {/if}

  <header class="menu-separator">Pacing</header>
  <ModelLockToggle isLocked={session.modelChoice?.isLocked === true} ontoggle={onlock} />
</section>

<style>
  .model-menu-body {
    display: grid;
    gap: 4px;
    min-inline-size: 240px;
  }

  .note {
    margin: 0;
    padding: 6px 10px;
    color: var(--on-surface-variant);
    font-size: 0.75rem;

    &.pending {
      color: var(--primary);
    }
  }
</style>
