<script lang="ts">
  import { uniqueBy } from "@/lib/util/data/unique";
  import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import type { ConfigFile } from "@/lib/types/settings";
  import { latestOnly } from "@/lib/util/async/latest-only";
  import { settledValue } from "@/lib/util/async/settled";
  import { isListedConfigFile } from "@/panels/config/files/config-files";
  import ConfigFileViewer from "@/panels/config/files/ConfigFileViewer.svelte";
  import SectionLabel from "@/panels/config/SectionLabel.svelte";

  // The config files relevant to the active agent, and the viewer for the one
  // picked. Both stay live as agents (or anyone) edit the files.
  const { agent }: { agent: string } = $props();

  // The list and the file on show remember the agent they were read for, so
  // the panel (not remounted when the active agent changes) never shows one
  // agent's files under another.
  let listing = $state<{
    agent: string;
    files: ConfigFile[];
  } | null>(null);
  let shown = $state<{
    agent: string;
    file: ConfigFile;
    content: string;
  } | null>(null);
  const files = $derived.by(() => {
    const isListedHere = listing?.agent === agent;
    if (!listing || !isListedHere) {
      return [];
    }

    return listing.files;
  });
  const current = $derived.by(() => {
    const isShownHere = shown?.agent === agent;
    if (!shown || !isShownHere) {
      return null;
    }

    return shown;
  });
  const selected = $derived(current?.file ?? null);
  const content = $derived(current?.content ?? "");
  const selectedRel = $derived(selected?.rel);
  // Fast clicks or a quick agent switch: only the newest list and the newest
  // read, for the agent and file still on show, may land.
  const settleLatestList = latestOnly();
  const settleLatestRead = latestOnly();

  /** Lists the agent's files, or null when a newer list or another agent
   *  superseded it - its answer must not land. */
  async function listFiles(requestedAgent: string) {
    const answer = await settleLatestList({
      promise: sendMessage(Command.CONFIG_LIST, { agent: requestedAgent }),
      isCurrent: () => requestedAgent === agent
    });
    if (!answer.isFresh) {
      return null;
    }

    listing = {
      agent: requestedAgent,
      files: answer.value
    };
    return answer.value;
  }

  async function readContent(file: ConfigFile) {
    if (!file.exists) {
      return "";
    }

    return await settledValue({
      promise: sendMessage(Command.CONFIG_READ, { rel: file.rel }),
      fallback: ""
    });
  }

  async function open(file: ConfigFile) {
    const requestedAgent = agent;
    const isRereading = current?.file.rel === file.rel;
    shown = {
      agent: requestedAgent,
      file,
      content: isRereading ? content : ""
    };
    const answer = await settleLatestRead({
      promise: readContent(file),
      isCurrent: () => requestedAgent === agent && shown?.file.rel === file.rel
    });
    if (answer.isFresh) {
      shown = {
        agent: requestedAgent,
        file,
        content: answer.value
      };
    }
  }

  async function openFirstWhenListening({ subscription, requestedAgent }: {
    subscription: MessageSubscription;
    requestedAgent: string;
  }) {
    await Promise.allSettled([subscription.ready()]);
    const listed = await listFiles(requestedAgent);
    const first = listed?.find(file => file.exists);
    if (first) {
      await open(first);
    }
  }

  // Keep the listed files live: when one of them is written, re-list them - a
  // file can appear or vanish - and re-read the one on show. Listening before
  // the first list, so a write between the two is not missed; re-armed with
  // each agent.
  $effect(() => {
    const requestedAgent = agent;
    const subscription = onMessage(EventType.FEED_CHANGE, async ({ data }) => {
      const isListedChange = isListedConfigFile({
        changedPath: data.path,
        files
      });
      if (!isListedChange) {
        return;
      }

      const listed = await listFiles(requestedAgent);
      const reshown = listed?.find(file => file.rel === selected?.rel);
      if (reshown) {
        await open(reshown);
      }
    });
    openFirstWhenListening({
      subscription,
      requestedAgent
    });
    return subscription;
  });
</script>

{#if files.length}
  <SectionLabel text="Project files" />
{/if}

{#each uniqueBy({ items: files, key: file => file.rel }) as file (file.rel)}
  <button
    class="row"
    class:selected={selectedRel === file.rel}
    disabled={!file.exists}
    onclick={() => open(file)}
  >
    <span class="kind {file.kind}">{file.kind}</span>
    <span class="relative-path">{file.rel}</span>
    {#if !file.exists}
      <span class="missing">absent</span>
    {/if}
  </button>
{/each}

<ConfigFileViewer {content} file={selected} />

<style>
  .row {
    display: flex;
    gap: 10px;
    align-items: center;
    inline-size: 100%;
    padding-block: 8px;
    padding-inline: 10px;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--on-surface);
    text-align: start;
    cursor: pointer;
    transition: background 140ms var(--ease);

    &:disabled {
      opacity: 0.45;
      cursor: default;
    }

    &:hover:not(:disabled) {
      background: var(--surface-2);
    }

    &.selected {
      background: var(--primary-container);
      color: var(--on-primary-container);
    }
  }

  .kind {
    flex: none;
    padding-block: 2px;
    padding-inline: 9px;
    border-radius: var(--radius-full);
    background: var(--surface-3);
    color: var(--on-surface-variant);
    font-weight: 700;
    font-size: 0.625rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;

    &.instructions {
      background: var(--tertiary-wash);
      color: var(--tertiary);
    }

    &.mcp {
      background: var(--primary-container);
      color: var(--on-primary-container);
    }
  }

  .relative-path {
    overflow: hidden;
    font-family: var(--font-monospace);
    font-size: 0.75rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .missing {
    margin-inline-start: auto;
    color: var(--on-surface-variant);
    font-style: italic;
    font-size: 0.625rem;
  }
</style>
