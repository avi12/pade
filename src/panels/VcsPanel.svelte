<script lang="ts">
  import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
  import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
  import { setPanelHeader } from "@/lib/stores/ui/sidePanel.svelte";
  import type { Commit, StatusEntry } from "@/lib/types/vcs";
  import { debounced } from "@/lib/util/async/debounce";
  import { latestOnly } from "@/lib/util/async/latest-only";
  import { pullWorkspace } from "@/lib/vcs/pull-workspace";
  import ChangesSection from "@/panels/vcs/ChangesSection.svelte";
  import "@/panels/vcs/chrome.css";
  import CommitLog from "@/panels/vcs/CommitLog.svelte";
  import { remoteUrls } from "@/panels/vcs/remoteUrls.svelte";
  import RestoreSection from "@/panels/vcs/RestoreSection.svelte";

  const COMMIT_LOG_LIMIT = 20;
  const REFRESH_DEBOUNCE_MS = 400;

  const { project }: { project: string } = $props();

  let entries = $state<StatusEntry[]>([]);
  let commits = $state<Commit[]>([]);
  let error = $state<string | null>(null);
  // A late response for the prior project must not repaint this panel after the
  // window has switched to another workspace.
  const settleLatest = latestOnly();

  async function load(workspace: string) {
    if (!workspace) {
      entries = [];
      commits = [];
      error = null;
      return;
    }

    try {
      const answer = await settleLatest({
        promise: Promise.all([
          sendMessage(Command.VCS_STATUS, { cwd: workspace }),
          sendMessage(Command.VCS_LOG, {
            cwd: workspace,
            limit: COMMIT_LOG_LIMIT
          })
        ]),
        isCurrent: () => workspace === project
      });
      if (!answer.isFresh) {
        return;
      }

      [entries, commits] = answer.value;
      error = null;
    } catch (caughtError) {
      error = String(caughtError);
      entries = [];
      commits = [];
    }
  }

  async function refresh() {
    await load(project);
  }

  // Debounced refresh so a burst of saves triggers one status fetch.
  const scheduledRefresh = debounced({
    task: refresh,
    delayMilliseconds: REFRESH_DEBOUNCE_MS
  });

  async function loadWhenListening({ workspace, subscriptions }: {
    workspace: string;
    subscriptions: MessageSubscription[];
  }) {
    await Promise.allSettled(subscriptions.map(subscription => subscription.ready()));
    await load(workspace);
  }

  // The lazy panel remains alive when this window switches projects, so each
  // project gets its own listeners, live before its first read so no change
  // between the two is missed. Only this panel's project counts: the window
  // also watches the projects behind it, and their changes say nothing about
  // this one's status. A branch switch, remote change, or git init reshapes
  // the status and the log without necessarily touching a watched file.
  $effect(() => {
    const workspace = project;
    function scheduleForOwnRoot({ data: { root } }: { data: { root: string } }) {
      if (root === workspace) {
        scheduledRefresh.schedule();
      }
    }

    const subscriptions = [
      onMessage(EventType.FEED_CHANGE, scheduleForOwnRoot),
      onMessage(EventType.GIT_STATE, scheduleForOwnRoot)
    ];
    loadWhenListening({
      workspace,
      subscriptions
    });
    return () => {
      scheduledRefresh.cancel();
      for (const stop of subscriptions) {
        stop();
      }
    };
  });

  // The header's refresh pulls first: a repo with a remote fast-forwards from
  // it (its toast says how that went), then status and log are read again.
  // The header spins its icon and holds further clicks until this settles.
  $effect(() => setPanelHeader({
    count: null,
    async refresh() {
      if (!project) {
        return;
      }

      const remote = await remoteUrls.load(project);
      if (remote !== null) {
        await pullWorkspace(project);
      }

      await refresh();
    }
  }));
</script>

<div class="version-control">
  {#if error}
    <p class="empty">Not a Git repository, or git is unavailable</p>
  {:else}
    <div class="scroll">
      {#key project}
        <RestoreSection {project} />
      {/key}

      <ChangesSection {entries} {project} />

      <CommitLog {commits} {project} />
    </div>
  {/if}
</div>

<style>
  .version-control {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .scroll {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    min-block-size: 0;
    padding-block: 2px 18px;
    padding-inline: 14px;
  }

  /* Shared panel chrome (group headers, sha, author line, empty state) lives
     in vcs/chrome.css so the section components share one copy. */

  /* The sections own their styles: vcs/RestoreSection.svelte,
     vcs/ChangesSection.svelte, vcs/CommitLog.svelte; shared chrome is
     vcs/chrome.css. */
</style>
