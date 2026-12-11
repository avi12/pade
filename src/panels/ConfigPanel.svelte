<script lang="ts">
  import { setPanelHeader } from "@/lib/stores/ui/sidePanel.svelte";
  import type { Agent } from "@/lib/types/agent";
  import AppearanceSettings from "@/panels/config/appearance/AppearanceSettings.svelte";
  import ChatStorageSettings from "@/panels/config/chat-storage/ChatStorageSettings.svelte";
  import DiscordSettings from "@/panels/config/DiscordSettings.svelte";
  import ProjectFiles from "@/panels/config/files/ProjectFiles.svelte";
  import AgentModelDefaults from "@/panels/config/models/AgentModelDefaults.svelte";
  import ResourceHeadroom from "@/panels/config/resources/ResourceHeadroom.svelte";
  import PerformanceSettings from "@/panels/config/PerformanceSettings.svelte";
  import SessionTabsSettings from "@/panels/config/SessionTabsSettings.svelte";
  import SettingsCard from "@/panels/config/SettingsCard.svelte";
  import SetupLink from "@/panels/config/SetupLink.svelte";
  import UpdateSettings from "@/panels/config/UpdateSettings.svelte";

  // Only the config files relevant to the active agent are listed. `project` is
  // what scopes the per-project settings below to this window's workspace.
  const { agent, agents, project, onshowpicker }: {
    agent: string;
    /** The installed agents - the only ones a starting model is offered for. */
    agents: Agent[];
    project: string;
    /** Show the project picker, where the agent, editor, folder and launch
     *  settings live - the sessions keep running behind it. */
    onshowpicker: () => void;
  } = $props();

  // Config has no count or refresh - clear those slots in the shared header.
  $effect(() => {
    setPanelHeader({
      count: null,
      refresh: null
    });
  });
</script>

<div class="configuration">
  <div class="scroll">
    <SetupLink onopen={onshowpicker} />

    <SettingsCard title="Appearance">
      <AppearanceSettings />
    </SettingsCard>

    <SettingsCard isCompact title="Session tabs">
      <SessionTabsSettings {project} />
    </SettingsCard>

    <SettingsCard title="Starting model">
      <p class="field-hint">
        Sessions start on these, and running ones switch when you change them - each tab can still switch from
        its model tag
      </p>
      <h4 class="field-label">Every workspace</h4>
      <AgentModelDefaults {agents} project={null} />
      <h4 class="field-label">This workspace</h4>
      <AgentModelDefaults {agents} {project} />
    </SettingsCard>

    <SettingsCard title="Resource headroom">
      <ResourceHeadroom />
    </SettingsCard>

    <SettingsCard title="Chat storage">
      <ChatStorageSettings {agents} />
    </SettingsCard>

    <SettingsCard title="Performance">
      <PerformanceSettings />
    </SettingsCard>

    <SettingsCard isCompact title="Discord">
      <DiscordSettings />
    </SettingsCard>

    <SettingsCard isCompact title="Updates">
      <UpdateSettings />
    </SettingsCard>

    <ProjectFiles {agent} />
  </div>
</div>

<style>
  .configuration {
    display: flex;
    flex-direction: column;
    block-size: 100%;
  }

  .scroll {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    min-block-size: 0;
    padding-block: 0 18px;
    padding-inline: 14px;
    animation: panel-swap 280ms var(--ease);
  }
</style>
