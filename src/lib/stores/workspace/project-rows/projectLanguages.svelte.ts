// Shared lazy language-share lookup for project rows - the GitHub-style language
// bar. Rides the visible-row batch (see visiblePathBatch), so only rows on screen
// pay for the source census behind it, and keeps it live: the rows on screen -
// and the projects the window follows, always - are watched (their git folders
// and their working trees, ignore rules applied), and a project whose files
// change is counted again once the burst settles.

import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { invalidateEditors } from "@/lib/stores/workspace/active-project/editors.svelte";
import { frontProject } from "@/lib/stores/workspace/active-project/frontProject.svelte";
import { isFollowedProject, watchedProjectPaths } from "@/lib/stores/workspace/project-rows/followed-projects";
import { refreshCachedProjectIcon } from "@/lib/stores/workspace/project-rows/projectIcons.svelte";
import {
  createVisiblePathBatch,
  PROJECT_ROW_CACHE_LIMIT
} from "@/lib/stores/workspace/project-rows/visiblePathBatch.svelte";
import type { LanguageShare } from "@/lib/types/editor";
import { createKeyedSerialQueue } from "@/lib/util/async/serial-queue";

/** Rows scroll past in bursts; the watch follows them once the list settles. */
const WATCH_SETTLE_MS = 300;
/** A git operation writes the index several times, and an agent writes files
 *  in bursts; count once the project has been quiet this long. */
const RECOUNT_SETTLE_MS = 1_500;

let watchTimer: ReturnType<typeof setTimeout> | undefined;
const recountTimers = new SvelteMap<string, ReturnType<typeof setTimeout>>();
let stopChanges: MessageSubscription | undefined;
/** One recount per project at a time, so each one's before/after compares
 *  against the count the previous one published. */
const enqueueRecount = createKeyedSerialQueue<string>();
let visiblePaths: string[] = [];
/** The projects the window follows and what to do when one's languages change. */
let followed: {
  paths: string[];
  onchange: (path: string) => Promise<void>;
} = {
  paths: [],
  async onchange() {}
};

async function watchProjects(paths: string[]) {
  try {
    await sendMessage(Command.WATCH_LANGUAGES, { paths });
  } catch (error) {
    console.warn("pade: could not watch the projects for language changes", error);
  }
}

/** Re-arm the backend watch on the followed projects plus the rows on screen,
 *  once the list has settled. */
function rearmWatch() {
  clearTimeout(watchTimer);
  watchTimer = setTimeout(
    () =>
      watchProjects(
        watchedProjectPaths({
          followed: followed.paths,
          visible: visiblePaths
        })
      ),
    WATCH_SETTLE_MS
  );
}

/** Count a project again; when it is a followed one and its mix moved, tell the
 *  window - an unchanged count after a commit asks nothing more of anyone. The
 *  old bar stays up until the new count lands, so a row on screen re-flows its
 *  segments in place rather than blanking. */
async function recount(path: string) {
  const before = JSON.stringify(projectLanguages.value(path));
  const after = JSON.stringify(await projectLanguages.refresh(path));
  // The same change may have been to the project's own icon.
  await refreshCachedProjectIcon(path);
  const isFollowed = isFollowedProject({
    followed: followed.paths,
    path
  });
  const isFollowedChange = isFollowed && before !== after;
  if (isFollowedChange) {
    await followed.onchange(path);
  }
}

/** Forget a listener the backend refused, so the next caller subscribes again. */
async function releaseIfRefused(subscription: MessageSubscription) {
  try {
    await subscription.ready();
  } catch (error) {
    subscription();
    const isStillOwn = stopChanges === subscription;
    if (isStillOwn) {
      stopChanges = undefined;
    }

    console.warn("pade: could not listen for language changes, the next row retries", error);
  }
}

function ensureListening() {
  if (stopChanges) {
    return;
  }

  const subscription = onMessage(EventType.LANGUAGES_CHANGED, ({ data: path }) => {
    clearTimeout(recountTimers.get(path));
    recountTimers.set(
      path,
      setTimeout(async () => {
        recountTimers.delete(path);
        await enqueueRecount({
          key: path,
          operation: async () => await recount(path)
        });
      }, RECOUNT_SETTLE_MS)
    );
  });
  stopChanges = subscription;
  queueMicrotask(async () => await releaseIfRefused(subscription));
}

const projectLanguages = createVisiblePathBatch<LanguageShare[]>({
  load: paths => sendMessage(Command.IDE_PROJECT_LANGUAGES, { paths }),
  cacheLimit: PROJECT_ROW_CACHE_LIMIT,
  onVisiblePathsChange(paths) {
    ensureListening();
    visiblePaths = paths;
    rearmWatch();
  }
});

/** Keep these projects counted and watched for as long as the window works in
 *  them - not only while their rows are on screen - and call `onchange` with a
 *  project whose language mix moved (the editor that suits it may have
 *  changed). Replaces the previous list; an empty list stops. */
export function followProjects({ paths, onchange }: { paths: string[]; onchange: (path: string) => Promise<void> }) {
  ensureListening();
  followed = {
    paths,
    onchange
  };

  for (const path of paths) {
    projectLanguages.request(path);
  }

  rearmWatch();
}

let onFrontProjectChange: ((path: string) => Promise<void>) | undefined;

/** What to do when the front project's language mix moves (re-pick its editor:
 *  a TypeScript app that grows a C# companion may now want a different one).
 *  Set once, by the window's services. */
export function onFrontProjectLanguagesChange(onchange: (path: string) => Promise<void>) {
  onFrontProjectChange = onchange;
}

// Follow the window's front project: it stays counted and watched for as long
// as it is in front. No project in front stops following.
$effect.root(() => {
  $effect(() => {
    const path = frontProject();
    untrack(() =>
      followProjects({
        paths: path === "" ? [] : [path],
        async onchange(changed) {
          invalidateEditors(changed);
          await onFrontProjectChange?.(changed);
        }
      })
    );
  });
});

/** Cached language shares: `undefined` while unresolved, `null` when the
 *  project has no countable source. */
export const projectLanguageShares = projectLanguages.value;

/** Shared attachment that measures a project only when its row becomes visible. */
export const observeProjectLanguages = projectLanguages.observe;

/** Re-check every cached project as its row shows, keeping the old bar until
 *  the answer lands - cheap, since the backend recounts only a project whose
 *  git index moved, or whose working tree a watch saw change, since its last
 *  count. */
export const revalidateProjectLanguages = projectLanguages.revalidate;
