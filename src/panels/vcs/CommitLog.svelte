<script lang="ts">
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import type { Commit, CommitDetail } from "@/lib/types/vcs";
  import { Key } from "@/lib/ui/keyboard/keys";
  import { hint } from "@/lib/ui/tooltip/hint.svelte";
  import CommitModal from "@/lib/vcs/CommitModal.svelte";
  import CommitStats from "@/lib/vcs/CommitStats.svelte";
  import { repositoryCommitUrl } from "@/lib/vcs/repository-links";
  import type { UnlistenFn } from "@tauri-apps/api/event";
  import { onDestroy, onMount, tick } from "svelte";

  // Recent commits: click a row to open the detail modal, Ctrl/Cmd-click (or
  // Ctrl/Cmd-Enter) to open the commit at its remote provider, arrow keys to move
  // through the log. This section owns the modal and its cached remote URL.
  const { project, commits }: {
    project: string;
    commits: Commit[];
  } = $props();

  let openCommit = $state<CommitDetail | null>(null);
  let remoteUrl = $state<string | null>(null);
  let elLog = $state<HTMLElement | null>(null);
  let unlistenGitState: UnlistenFn | undefined;

  async function loadRemoteUrl(workspace = project) {
    try {
      const next = await sendMessage(Command.VCS_REMOTE_URL, { cwd: workspace });
      if (workspace !== project) {
        return;
      }

      remoteUrl = next;
    } catch {
      if (workspace !== project) {
        return;
      }

      remoteUrl = null;
    }
  }

  onMount(async () => {
    await loadRemoteUrl();
    // A `git remote add`/`remove` (or git init) flips whether remote links
    // exist - re-read the remote the moment the live git state changes.
    unlistenGitState = await onMessage(EventType.GIT_STATE, async ({ data: { root } }) => {
      if (root === project) {
        await loadRemoteUrl();
      }
    }).ready();
  });

  onDestroy(() => unlistenGitState?.());

  // Commits that just arrived (a pull, or a commit landing while the panel is
  // open) pop in; the first read of a repository and a switch to another one
  // show their log as it is.
  let incomingIds = $state.raw<ReadonlySet<string>>(new Set());
  let shownIds = new Set<string>();
  let shownProject = "";
  $effect.pre(() => {
    const ids = commits.map(commit => commit.id);
    const isSameLog = project === shownProject && shownIds.size > 0;
    incomingIds = isSameLog ? new Set(ids.filter(id => !shownIds.has(id))) : new Set();
    shownIds = new Set(ids);
    shownProject = project;
  });

  // This component stays mounted while the parent panel retargets. The commit
  // detail and remote from the old repository must not bleed into the next one.
  $effect(() => {
    if (!project) {
      return;
    }

    openCommit = null;
    loadRemoteUrl(project);
  });

  // Opening the commit externally is best-effort - a missing remote or a
  // failed browser launch must not surface as an error here.
  async function openCommitOnRemote(commit: Commit) {
    await Promise.allSettled([openOnRemote(commit)]);
  }

  async function openOnRemote(commit: Commit) {
    const base = remoteUrl ?? (await sendMessage(Command.VCS_REMOTE_URL, { cwd: project }));
    remoteUrl = base;

    const commitUrl = repositoryCommitUrl({
      remoteUrl: base,
      commit: commit.id
    });
    if (commitUrl) {
      await sendMessage(Command.OPEN_URL, { url: commitUrl });
    }
  }
</script>

<section class="group log">
  <h3>Recent commits</h3>
  <ul bind:this={elLog} class="log-list">
    {#each commits as commit, index (commit.id)}
      <li class:incoming={incomingIds.has(commit.id)}>
        <button
          class="commit"
          {@attach hint(() => "Enter to view · Ctrl-click or Ctrl-Enter opens on remote")}
          aria-label="Commit {commit.short}: {commit.summary}, by {commit.author} {commit.when}"
          data-commit
          onclick={async e => {
            const wantsRemote = e.ctrlKey || e.metaKey;
            if (wantsRemote) {
              e.preventDefault();
              openCommitOnRemote(commit);
              return;
            }

            try {
              openCommit = await sendMessage(Command.VCS_COMMIT, {
                cwd: project,
                sha: commit.id
              });
            } catch {
              openCommit = null;
            }
          }}
          onkeydown={async e => {
            const isDown = e.key === Key.ARROW_DOWN;
            const isUp = e.key === Key.ARROW_UP;
            if (isDown || isUp) {
              e.preventDefault();
              const count = commits.length;
              const next = isDown ? (index + 1) % count : (index - 1 + count) % count;
              await tick();
              elLog?.querySelectorAll<HTMLElement>("[data-commit]")[next]?.focus();
              return;
            }

            const isOpenKey = e.key === Key.ENTER || e.key === Key.SPACE;
            if (isOpenKey && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              openCommitOnRemote(commit);
            }
          }}
        >
          <span class="c-top">
            <code class="commit-hash">{commit.short}</code>
            <span class="message">{commit.summary}</span>
          </span>
          <span class="c-bot">
            <span class="author-details">{commit.author} · {commit.when}</span>
            <span class="stats">
              <CommitStats additions={commit.additions} deletions={commit.deletions} files={commit.files} />
            </span>
          </span>
        </button>
      </li>
    {/each}
  </ul>
</section>

{#if openCommit}
  <CommitModal commit={openCommit} onclose={() => (openCommit = null)} {project} {remoteUrl} />
{/if}

<style>
  .log-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;

    /* A just-arrived commit pops in (the shared `pop-in`, motion.css) and
       holds an accent wash for a moment so the eye finds it; the global
       reduced-motion reset leaves it still. */
    .incoming {
      border-radius: var(--radius-small);
      animation:
        pop-in 320ms var(--ease-settle) both,
        incoming-wash 2400ms var(--ease) both;
    }
  }

  @keyframes incoming-wash {
    0%,
    40% {
      background: color-mix(in sRGB, var(--primary) 18%, transparent);
    }

    100% {
      background: transparent;
    }
  }

  .commit {
    display: flex;
    flex-direction: column;
    gap: 3px;
    inline-size: 100%;
    padding-block: 8px;
    padding-inline: 10px;
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: var(--on-surface);
    text-align: start;
    cursor: pointer;
    transition: background 120ms var(--ease);

    &:hover {
      background: var(--surface-2);
    }

    .c-top {
      display: flex;
      gap: 10px;
      align-items: baseline;
      inline-size: 100%;
    }

    .message {
      flex: 1;
      overflow: hidden;
      min-inline-size: 0;
      font-size: 0.8125rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .c-bot {
      display: flex;
      gap: 10px;
      align-items: center;
      inline-size: 100%;
      color: var(--on-surface-variant);
      font-size: 0.6875rem;
    }

    .stats {
      display: flex;
      gap: 8px;
      align-items: center;
      margin-inline-start: auto;
      font-weight: 600;
    }
  }
</style>
