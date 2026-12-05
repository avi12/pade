// Shared lazy lookup of a project's own icon for project rows. Rides the
// visible-row batch (see visiblePathBatch), apart from the language lookups, so
// a row draws its language logo first and swaps when the icon lands.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import {
  createVisiblePathBatch,
  PROJECT_ROW_CACHE_LIMIT
} from "@/lib/stores/workspace/project-rows/visiblePathBatch.svelte";
import type { ProjectIcon } from "@/lib/types/workspace";

/** The size a row draws its icon at, in CSS pixels. */
const PROJECT_ICON_CSS_PIXELS = 16;

const projectIcons = createVisiblePathBatch<ProjectIcon>({
  load: paths =>
    sendMessage(Command.PROJECT_ICONS, {
      paths,
      pixels: Math.ceil(PROJECT_ICON_CSS_PIXELS * (globalThis.devicePixelRatio || 1))
    }),
  cacheLimit: PROJECT_ROW_CACHE_LIMIT
});

/** Cached icon: `undefined` while unresolved, `null` when the project has none. */
export const projectIcon = projectIcons.value;

/** Shared attachment that reads an icon only when its row becomes visible. */
export const observeProjectIcon = projectIcons.observe;

/** Re-check every cached icon as its row shows, keeping the old one until the
 *  answer lands. */
export const revalidateProjectIcons = projectIcons.revalidate;

/** Read a project's icon again after its files changed, if a row has shown it. */
export async function refreshCachedProjectIcon(path: string) {
  if (projectIcons.value(path) !== undefined) {
    await projectIcons.refresh(path);
  }
}
