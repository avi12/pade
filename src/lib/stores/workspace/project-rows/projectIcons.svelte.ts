// Shared lazy lookup of a project's own icon for project rows. Rides the
// visible-row batch (see visiblePathBatch), apart from the language lookups, so
// a row draws its language logo first and swaps when the icon lands.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import {
  createVisiblePathBatch,
  PROJECT_ROW_CACHE_LIMIT
} from "@/lib/stores/workspace/project-rows/visiblePathBatch.svelte";
import type { ProjectIcon } from "@/lib/types/workspace";
import { trimIcon } from "@/lib/workspace/display/trim-icon";

/** The largest box an own icon fills (the top bar's; rows are smaller), in CSS
 *  pixels. Every box shares one cached picture, so it is read for this one. */
export const HEADER_PROJECT_ICON_CSS_PIXELS = 24;
/** Asked for beyond the box, so cutting a picture's transparent padding still
 *  leaves enough pixels to fill it. */
const PADDING_HEADROOM = 2;

async function loadTrimmedIcons(paths: string[]) {
  const boxPixels = Math.ceil(HEADER_PROJECT_ICON_CSS_PIXELS * (globalThis.devicePixelRatio || 1));
  const icons = await sendMessage(Command.PROJECT_ICONS, {
    paths,
    pixels: boxPixels * PADDING_HEADROOM
  });
  const trimmed = await Promise.all(
    Object.entries(icons).map(async ([path, icon]) => {
      const dataUrl = await trimIcon({
        dataUrl: icon.dataUrl,
        boxPixels
      });
      return [
        path,
        {
          ...icon,
          dataUrl
        }
      ] as const;
    })
  );
  return Object.fromEntries(trimmed);
}

const projectIcons = createVisiblePathBatch<ProjectIcon>({
  load: loadTrimmedIcons,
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
