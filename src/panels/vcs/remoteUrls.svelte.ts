// Each project's git remote URL, one home for the side panels: the Change
// Feed's "Sync all" gate, the commit log's remote links and the version-control
// header's pull all read it here instead of each asking `vcs_remote_url`. A
// project is followed while a panel shows it: GIT_STATE (subscribed before the
// first read) re-reads it, and a late answer never lands over a newer one.

import { SvelteMap } from "svelte/reactivity";

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { latestOnlyByKey } from "@/lib/util/async/latest-only";
import { settledValue } from "@/lib/util/async/settled";

export function createRemoteUrls() {
  /** null: no remote, or not a repository. */
  const remotes = new SvelteMap<string, string | null>();
  const followers = new Map<string, number>();
  const settle = latestOnlyByKey<string>();
  let subscription: MessageSubscription | undefined;

  /** Read a project's remote now; resolves to the freshest known URL. */
  async function load(root: string) {
    const answer = await settle({
      key: root,
      promise: settledValue<string | null>({
        promise: sendMessage(Command.VCS_REMOTE_URL, { cwd: root }),
        fallback: null
      }),
      isCurrent: () => true
    });
    if (answer.isFresh) {
      remotes.set(root, answer.value);
    }

    return remotes.get(root) ?? null;
  }

  async function reloadFollowed(root: string) {
    const isFollowed = followers.has(root);
    if (isFollowed) {
      await load(root);
    }
  }

  async function loadWhenListening({ own, root }: { own: MessageSubscription; root: string }) {
    await settledValue({
      promise: own.ready(),
      fallback: own
    });
    await reloadFollowed(root);
  }

  /** Keep `root`'s remote live while the caller shows it; returns its teardown. */
  function follow(root: string) {
    const count = followers.get(root) ?? 0;
    followers.set(root, count + 1);
    subscription ??= onMessage(EventType.GIT_STATE, ({ data }) => reloadFollowed(data.root));
    const isFirstFollower = count === 0;
    if (isFirstFollower) {
      loadWhenListening({
        own: subscription,
        root
      });
    }

    let isFollowing = true;
    return () => {
      if (!isFollowing) {
        return;
      }

      isFollowing = false;
      const remaining = (followers.get(root) ?? 1) - 1;
      if (remaining > 0) {
        followers.set(root, remaining);
        return;
      }

      followers.delete(root);

      if (followers.size === 0) {
        subscription?.();
        subscription = undefined;
      }
    };
  }

  return {
    /** The project's remote URL; undefined until its first read lands. */
    of: (root: string) => remotes.get(root),
    load,
    follow
  };
}

/** The side panels' one view of each project's remote. */
export const remoteUrls = createRemoteUrls();
