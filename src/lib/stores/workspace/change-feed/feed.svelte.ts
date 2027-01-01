// Persistent accumulation of the Change Feed's events (SoC: cross-component state
// lives in lib/stores). ChangeFeed mounts and unmounts as the side panel switches,
// so keeping the feed in component-local state emptied it on every switch - the
// backend keeps no replay. This module owns the single live subscription to the
// feed stream, started once and never torn down, so events keep arriving while the
// panel is closed and survive its remount.
//
// The window watches every project it holds a session of, and each event names
// the held root it belongs to, so every project gathers its own feed whether it
// is in front or not; the panel shows the front project's.

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { FEED_BATCH_MS, foldBatch } from "@/lib/feed/watch/feed-batch";
import { cappedFeed } from "@/lib/feed/watch/feed-cap";
import { eventsForLiveWatch, readFeedSnapshot, saveFeedSnapshot } from "@/lib/feed/watch/feed-snapshot";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { frontProject } from "@/lib/stores/workspace/active-project/frontProject.svelte";
import type { ChangeEvent } from "@/lib/types/feed";
import { latestOnlyByKey } from "@/lib/util/async/latest-only";
import { baseName } from "@/lib/util/paths";

// Editor/tool scratch files that churn during an atomic save (write to a temp
// name, then rename over the target) - noise, not real changes. Match the shapes
// the feed sees: a `.tmp.` infix, a `_tmp_` scratch name, a vim swap, a trailing
// `~` backup, a long numeric atomic-save suffix, or `sed -i`'s scratch file
// (`sed` and six random characters, renamed over the file it edits).
const TEMP_FILE_RE = /^_tmp_|\.tmp\.|\.sw[a-z]$|~$|\.\d{7,}$|^sed[a-z\d]{6}$/i;

const NO_EVENTS: ChangeEvent[] = [];

// Each held project's feed, keyed by its root as the window holds it - the
// spelling `watch_projects` was sent and every event's `root` carries back.
const feedsByProject = new SvelteMap<string, ChangeEvent[]>();

// When each held project's backend watch armed. A reload saves a project's feed
// under it and restores only into that same watch (see feed-snapshot). Learned
// when the project is first held, and again on its first event when that was too
// early: a freshly held project is asked about before `watch_projects` has armed
// it, so the first answer carries no arming - and with no identity to save
// under, the unload save skipped it and an F5 emptied its feed. Bookkeeping,
// never rendered.
const armedAtByProject = new SvelteMap<string, number>();

// The stream is subscribed exactly once for the process lifetime.
let stopFeedSubscription: (() => void) | undefined;

/** The front project's live feed - newest-first and capped. Reactive, so the
 *  panel re-renders as events land whether or not it is currently mounted, and
 *  shows another project's the moment that one comes to the front. */
export const feedStore = {
  get events() {
    return feedsByProject.get(frontProject()) ?? NO_EVENTS;
  },
  /** Whether the front project has a `.gitignore` - the feed offers its "hide
   *  ignored" switch only then. Follows the file being created or deleted. */
  get hasGitignore() {
    return projectsWithGitignore.has(frontProject());
  }
};

// The held projects whose root has a `.gitignore`, as the backend last said.
const projectsWithGitignore = new SvelteSet<string>();

// When the backend's watch of `root` armed; `null` while it is not armed yet,
// or when the backend cannot say - either way there is no watch to tie to.
// The same read says whether the root has a `.gitignore`.
async function liveArmedAt(root: string) {
  try {
    const status = await sendMessage(Command.WATCH_STATUS, { root });
    rememberGitignore({
      root,
      hasGitignore: status.hasGitignore
    });
    return status.armedAt;
  } catch {
    return null;
  }
}

function rememberGitignore({ root, hasGitignore }: { root: string; hasGitignore: boolean }) {
  if (hasGitignore) {
    projectsWithGitignore.add(root);
  } else {
    projectsWithGitignore.delete(root);
  }
}

// Learn the watch now feeding `root`, and - after a reload - put back the events
// that same watch had already surfaced, behind any that arrived since.
async function adoptLiveWatch(root: string) {
  const armedAt = await liveArmedAt(root);
  const isStillHeld = feedsByProject.has(root);
  if (armedAt === null || !isStillHeld) {
    return;
  }

  armedAtByProject.set(root, armedAt);
  const restored = eventsForLiveWatch({
    snapshot: readFeedSnapshot(),
    root,
    watch: {
      armedAt
    }
  });
  if (restored.length === 0) {
    return;
  }

  const current = feedsByProject.get(root) ?? NO_EVENTS;
  const arrivedSince = new Set(current.map(event => event.id));
  const earlier = restored.filter(event => !arrivedSince.has(event.id));
  feedsByProject.set(root, cappedFeed([...current, ...earlier]));
}

// Hand every held project's feed to the reloaded page. `pagehide` is the last
// synchronous moment before the webview drops this page, so the save happens once
// per unload rather than re-serializing every feed on every change.
function saveFeedsOnUnload() {
  const feeds = [];
  for (const [root, events] of feedsByProject) {
    const armedAt = armedAtByProject.get(root);
    if (armedAt !== undefined) {
      feeds.push({
        root,
        armedAt,
        events
      });
    }
  }

  saveFeedSnapshot({ feeds });
}

// Changes landed since the last fold, by root, in arrival order. They gather for
// FEED_BATCH_MS and fold into the feed together: a burst is one update.
const arrivedByProject = new SvelteMap<string, ChangeEvent[]>();
let batchTimer: ReturnType<typeof setTimeout> | undefined;

function foldArrived() {
  batchTimer = undefined;
  for (const [root, arrived] of arrivedByProject) {
    const current = feedsByProject.get(root);
    if (current === undefined) {
      continue;
    }

    feedsByProject.set(
      root,
      foldBatch({
        current,
        arrived
      })
    );

    // An event proves the watch is armed, so an identity missed when the project
    // was first held can be learned now.
    if (!armedAtByProject.has(root)) {
      queueMicrotask(async () => await adoptLiveWatch(root));
    }
  }

  arrivedByProject.clear();
}

function fileChange(event: ChangeEvent) {
  const isScratchFile = TEMP_FILE_RE.test(baseName(event.path));
  const isUnheldProject = !feedsByProject.has(event.root);
  const isNoise = isUnheldProject || isScratchFile;
  if (isNoise) {
    return;
  }

  arrivedByProject.set(event.root, [...(arrivedByProject.get(event.root) ?? []), event]);
  batchTimer ??= setTimeout(foldArrived, FEED_BATCH_MS);
}

// The ignore rules are live: editing (or creating, or deleting) a .gitignore - and
// a mid-session `git init` - re-marks what that project's feed already holds, so
// a path the project just started ignoring hides and one it stopped ignoring
// comes back, and the "hide ignored" switch appears or goes with the file.
// The backend is the one authority on "ignored" (git's own rules in a repo, the
// root .gitignore + tech inference otherwise); the store only asks.
const settleIgnored = latestOnlyByKey<string>();

async function remarkIgnored(root: string) {
  await liveArmedAt(root);
  const events = feedsByProject.get(root) ?? NO_EVENTS;
  const paths = [...new Set(events.map(event => event.path))];
  if (paths.length === 0) {
    return;
  }

  const asked = new Set(paths);
  const answer = await settleIgnored({
    key: root,
    promise: sendMessage(Command.FEED_IGNORED, { paths }),
    isCurrent: () => feedsByProject.has(root)
  });
  const current = feedsByProject.get(root);
  const isApplicable = answer.isFresh && current !== undefined;
  if (!isApplicable) {
    return;
  }

  const nowIgnored = new Set(answer.value);

  feedsByProject.set(
    root,
    current.map(event => {
      // A change that landed while the backend was answering was never asked
      // about: it keeps the mark it arrived with.
      const isIgnored = nowIgnored.has(event.path);
      const isMarkKept = !asked.has(event.path) || event.isIgnored === isIgnored;
      return isMarkKept
        ? event
        : {
            ...event,
            isIgnored
          };
    })
  );
}

/** Subscribe once to the backend feed stream. Idempotent - a second call is a
 *  no-op - and never unsubscribed, so events accumulate across panel remounts. */
async function startFeedSubscription() {
  if (stopFeedSubscription) {
    return;
  }

  const subscriptions = [
    onMessage(EventType.FEED_CHANGE, ({ data: event }) => fileChange(event)),
    onMessage(EventType.FEED_IGNORE_CHANGED, async ({ data: { root } }) => await remarkIgnored(root))
  ];
  function stopAll() {
    for (const stop of subscriptions) {
      stop();
    }
    removeEventListener("pagehide", saveFeedsOnUnload);
  }

  stopFeedSubscription = stopAll;
  addEventListener("pagehide", saveFeedsOnUnload);
  try {
    await Promise.all(subscriptions.map(async subscription => await subscription.ready()));
  } catch (error) {
    // Roll back every listener, so a retry never leaves one hearing twice.
    stopAll();
    const isStillOwn = stopFeedSubscription === stopAll;
    if (isStillOwn) {
      stopFeedSubscription = undefined;
    }

    console.warn("pade: could not subscribe to the change feed, the next held-set change retries", error);
  }
}

/** Gather a feed for each of `projects` - the projects the window holds a
 *  session of - and drop the feed of any project no longer among them: the
 *  window holds no session of it any more, so it would never be shown again.
 *  A project newly held learns its live watch, restoring what a reload would
 *  have lost. Also lazily arms the singleton subscription on first use. */
export function keepFeedsOf(projects: string[]) {
  // Arming the singleton subscription is a self-contained side effect with no
  // follow-up here - the store reacts as events land, and startFeedSubscription
  // owns its own error handling - so it runs on its own in a microtask.
  queueMicrotask(startFeedSubscription);

  for (const project of feedsByProject.keys()) {
    if (!projects.includes(project)) {
      feedsByProject.delete(project);
      armedAtByProject.delete(project);
      projectsWithGitignore.delete(project);
    }
  }

  for (const project of projects) {
    if (!feedsByProject.has(project)) {
      feedsByProject.set(project, []);
      queueMicrotask(async () => await adoptLiveWatch(project));
    }
  }
}
