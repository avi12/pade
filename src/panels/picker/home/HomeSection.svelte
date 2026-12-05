<script lang="ts">
  import { agentIconName } from "@/lib/agent/agent-icon";
  import Icon from "@/lib/Icon.svelte";
  import type { Agent } from "@/lib/types/agent";
  import { realAgents as toRealAgents } from "@/lib/types/agent";
  import type { OpenTarget } from "@/lib/types/window";
  import type { ProjectEntry } from "@/lib/types/workspace";
  import { collapseRow, expandRow } from "@/lib/ui/motion";
  import { displayName } from "@/lib/util/paths";
  import { nameError } from "@/lib/validate";
  import ProjectKindIcon from "@/lib/workspace/display/ProjectKindIcon.svelte";
  import RootedName from "@/lib/workspace/display/RootedName.svelte";
  import HomeProjectMenu from "@/panels/picker/home-menu/HomeProjectMenu.svelte";
  import {
    newProjectNameProblem,
    ProjectChoice,
    projectTrigger,
    resolveHomeStart
  } from "@/panels/picker/home/home-composer";
  import HomeAgentMenu from "@/panels/picker/home/HomeAgentMenu.svelte";
  import HomeNewProjectField from "@/panels/picker/home/HomeNewProjectField.svelte";
  import HomeStartButton from "@/panels/picker/home/HomeStartButton.svelte";
  import type { CreateTarget } from "@/panels/picker/home/new-project";
  import type { ProjectOption } from "@/panels/picker/home/project-suggestions";

  // Home: the picker's composer card - one prompt field with a project menu on
  // its left and an LLM menu on its right, then Start. The project menu lists
  // recent and scanned projects, then New / Open / Clone. "New project in
  // {root}/" turns the trigger into the name field, under that root;
  // starting there creates (saves) the project and opens it with the typed
  // first prompt, while an existing project (a row, an opened folder, a fresh
  // clone) opens straight into the workspace (recorded in recent history).
  let {
    agents,
    defaultAgent,
    roots,
    recentProjects,
    labels,
    projectsByRoot,
    onopen,
    onnewroot,
    createIn = $bindable("")
  }: {
    agents: Agent[];
    defaultAgent: string | null;
    roots: string[];
    recentProjects: string[];
    /** Friendly display labels per path. */
    labels: Record<string, string>;
    projectsByRoot: Record<string, ProjectEntry[]>;
    onopen: (target: OpenTarget) => void;
    onnewroot: () => void;
    createIn?: string;
  } = $props();

  const PROJECT_MENU_ID = "home-project-menu";
  const AGENT_MENU_ID = "home-agent-menu";
  const PROMPT_ID = "home-prompt";
  const NAME_FIELD_ID = "home-project-name";
  const NAME_PROBLEM_ID = "home-project-name-problem";
  const ROOT_MENU_ID = "home-root-menu";
  const START_FORM_ID = "home-start";

  // The installed coding agents (the shell fallback isn't a choice).
  const realAgents = $derived(toRealAgents(agents));
  let chosenAgent = $state<string | null>(null);
  const selectedAgent = $derived(chosenAgent ?? defaultAgent ?? realAgents[0]?.id ?? null);
  const selectedAgentLabel = $derived(realAgents.find(agent => agent.id === selectedAgent)?.label);

  let prompt = $state("");
  let selectedPath = $state("");
  const selectedName = $derived(
    selectedPath ? displayName({
      path: selectedPath,
      labels
    }) : null
  );

  // The menu's project options: recents first, then every scanned project not
  // already listed - one home for the dedupe so the two groups never overlap.
  const recentOptions = $derived(
    recentProjects.map(path => ({
      path,
      name: displayName({
        path,
        labels
      })
    }))
  );
  const scannedOptions = $derived(
    Object.values(projectsByRoot)
      .flat()
      .filter(entry => !recentProjects.includes(entry.path))
      .map(entry => ({
        path: entry.path,
        name: displayName({
          path: entry.path,
          labels
        })
      }))
  );
  // The menu renders every non-empty group through one item block, so the
  // recent and scanned rows can never drift apart.
  const menuGroups = $derived.by(() => {
    const groups: {
      head: string;
      isSeparated: boolean;
      options: ProjectOption[];
    }[] = [];
    if (recentOptions.length > 0) {
      groups.push({
        head: "Recent",
        isSeparated: false,
        options: recentOptions
      });
    }

    if (scannedOptions.length > 0) {
      groups.push({
        head: "All projects",
        isSeparated: recentOptions.length > 0,
        options: scannedOptions
      });
    }

    return groups;
  });

  // What the project menu picked. A new project turns the trigger into its
  // name field (the root was picked in the menu). Collisions surface from the
  // submit's own authoritative probe (tagged with the name + root it
  // described, so typing on never shows a stale verdict).
  let choice = $state<ProjectChoice>(ProjectChoice.EXISTING);
  const isNewProject = $derived(choice === ProjectChoice.NEW);
  let createName = $state("");
  const trimmedName = $derived(createName.trim());
  let lastProbe = $state<(CreateTarget & {
    root: string;
    name: string;
  }) | null>(null);
  const createTargetExists = $derived(
    lastProbe !== null &&
    lastProbe.name === trimmedName &&
    lastProbe.root === createIn &&
    (lastProbe.isDir || lastProbe.isFile)
  );

  const resolution = $derived(
    resolveHomeStart({
      selectedPath,
      choice,
      root: createIn,
      rawName: createName,
      rawPrompt: prompt,
      agent: selectedAgent
    })
  );
  const agentTriggerLabel = $derived(selectedAgentLabel ?? "No LLMs found");
  const isExistingFolder = $derived(createTargetExists && lastProbe?.isDir === true);
  const isTakenByFile = $derived(createTargetExists && lastProbe?.isFile === true);
  // Why the new name can't be created - only while a new project is picked.
  const nameProblem = $derived.by(() => {
    if (!isNewProject) {
      return null;
    }

    return newProjectNameProblem({
      nameError: nameError(createName),
      isTakenByFile,
      isExistingFolder
    });
  });
  const trigger = $derived(
    projectTrigger({
      choice,
      root: createIn,
      selectedName,
      selectedPath
    })
  );
  // Bumped on every New pick, so the name field takes focus each time.
  let nameFocusRequest = $state(0);

  // An existing project becomes the composer's project - a menu row, a folder
  // opened or cloned in its foot, or a suggestion under the new name.
  function pickProject(path: string) {
    selectedPath = path;
    choice = ProjectChoice.EXISTING;
  }
</script>

<section class="home" aria-label="Home">
  <h2>Home</h2>
  <div class="card">
    <label class="prompt-label" for={PROMPT_ID}>First prompt</label>
    <textarea
      id={PROMPT_ID}
      class="prompt text-field"
      placeholder="What should the agent do first?"
      rows="3"
      bind:value={prompt}
    ></textarea>

    <!-- Its own empty form, because the project menu's Open and Clone panels
         are forms of their own inside the row: the name field and Start join
         it by id, so Enter in the name starts exactly as Start does. -->
    <form id={START_FORM_ID} hidden onsubmit={e => e.preventDefault()}></form>

    <div class="controls">
      <div class="row">
        <span style:anchor-name="--{PROJECT_MENU_ID}" class="menu-host">
          {#if isNewProject}
            <HomeNewProjectField
              fieldId={NAME_FIELD_ID}
              focusRequest={nameFocusRequest}
              formId={START_FORM_ID}
              isInvalid={nameProblem !== null}
              menuId={PROJECT_MENU_ID}
              {onnewroot}
              onpick={pickProject}
              prefix={trigger.prefix}
              problemId={NAME_PROBLEM_ID}
              projects={[...recentOptions, ...scannedOptions]}
              rootMenuId={ROOT_MENU_ID}
              {roots}
              bind:createIn
              bind:name={createName}
            />
          {:else}
            <button
              class="select field-trigger menu-trigger"
              aria-label="Project"
              popovertarget={PROJECT_MENU_ID}
              type="button"
            >
              {#if selectedPath}
                <ProjectKindIcon path={selectedPath} />
              {:else}
                <Icon name="folder" size={15} />
              {/if}
              <span class="current">
                <RootedName name={trigger.name} prefix={trigger.prefix} />
              </span>
              <span class="caret" aria-hidden="true">▾</span>
            </button>
          {/if}
          <HomeProjectMenu
            {choice}
            groups={menuGroups}
            menuId={PROJECT_MENU_ID}
            onnew={root => {
              selectedPath = "";

              if (root) {
                createIn = root;
              }

              choice = ProjectChoice.NEW;
              nameFocusRequest += 1;
            }}
            {onnewroot}
            onpick={pickProject}
            ontemp={() => {
              selectedPath = "";
              choice = ProjectChoice.TEMP;
            }}
            {roots}
            {selectedPath}
            bind:createIn
          />
        </span>

        <span style:anchor-name="--{AGENT_MENU_ID}" class="menu-host">
          <button
            class="select field-trigger menu-trigger"
            aria-label="LLM"
            disabled={realAgents.length === 0}
            popovertarget={AGENT_MENU_ID}
            type="button"
          >
            {#if selectedAgent}
              <Icon name={agentIconName(selectedAgent)} size={15} />
            {/if}
            <span class="current">{agentTriggerLabel}</span>
            <span class="caret" aria-hidden="true">▾</span>
          </button>
          <HomeAgentMenu
            agents={realAgents}
            menuId={AGENT_MENU_ID}
            onpick={agentId => (chosenAgent = agentId)}
            {selectedAgent}
          />
        </span>

        <HomeStartButton
          agent={selectedAgent}
          formId={START_FORM_ID}
          {onopen}
          onprobe={target =>
            (lastProbe = {
              ...target,
              root: createIn,
              name: trimmedName
            })}
          rawName={createName}
          rawPrompt={prompt}
          {resolution}
        />
      </div>

      {#if nameProblem !== null}
        <output id={NAME_PROBLEM_ID} class="field-error" in:expandRow out:collapseRow>{nameProblem}</output>
      {/if}
    </div>
  </div>
</section>

<style>
  /* Home composer - one card: the prompt field over a row with the project
     menu on the left, the LLM menu on the right, and Start last. */
  .card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 20px;
    border: 1px solid var(--outline);
    border-radius: var(--radius-large);
    background: var(--surface-1);
  }

  .prompt-label {
    color: var(--on-surface-variant);
    font-weight: 700;
    font-size: 0.75rem;
  }

  .prompt {
    inline-size: 100%;
    resize: vertical;
  }

  /* The row and the new name's problem under it, which sits closer to the
     row than the card's gap. */
  .controls {
    display: flex;
    flex-direction: column;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  /* The project / LLM triggers read as fields (the shared .field-trigger
     look, padded like the new-project field that takes their place),
     labels that ellipsis instead of pushing Start off the row. */
  .select {
    --project-kind-icon-size: 1rem;

    display: inline-flex;
    gap: 8px;
    align-items: center;
    min-inline-size: 0;
    max-inline-size: 100%;
    padding-block: var(--field-padding-block);
    padding-inline: var(--field-padding-inline);
    transition: border-color 150ms var(--ease);

    &:disabled {
      opacity: 0.6;
      cursor: default;
    }

    .current {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .caret {
      flex: none;
      font-size: 0.5625rem;
      opacity: 0.7;
    }
  }

  /* The project trigger takes the free width so its path prints in full. */
  .row .menu-host:first-child {
    display: inline-flex;
    flex: 1 1 180px;
    min-inline-size: 0;

    .select {
      flex: 1;
      min-inline-size: 0;
    }
  }
</style>
