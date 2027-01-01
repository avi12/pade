// One-shot project-evidence coordination for newly created workspaces. The
// filesystem event arms a cheap marker probe; project-kind and editor stores
// remain responsible for their own cached state.

import type { UnlistenFn } from "@tauri-apps/api/event";

import { EventType, onMessage } from "@/lib/ipc/messaging";
import { refreshEditors } from "@/lib/stores/workspace/active-project/editors.svelte";
import { refreshProjectKind } from "@/lib/stores/workspace/project-rows/projectKinds.svelte";
import { ChangeKind } from "@/lib/types/feed";
import { isUnderDirectory } from "@/lib/workspace/relocate/workspace-relocate";

const MARKER_SETTLE_MS = 300;

const newProjects = new Set<string>();

const markerTimers = new Map<string, ReturnType<typeof setTimeout>>();
let unlistenEvidence: UnlistenFn | undefined;

async function detectNewProjectMarker(project: string) {
  markerTimers.delete(project);
  const kind = await refreshProjectKind(project);
  if (!kind) {
    return;
  }

  newProjects.delete(project);
  await refreshEditors(project);
}

function scheduleMarkerDetection(project: string) {
  const previous = markerTimers.get(project);
  if (previous !== undefined) {
    clearTimeout(previous);
  }

  markerTimers.set(
    project,
    setTimeout(async () => {
      await detectNewProjectMarker(project);
    }, MARKER_SETTLE_MS)
  );
}

/** Subscribe once to filesystem changes. Only newly-created workspaces are armed;
 * their cheap registry marker probe retires permanently after its first match. */
export async function initNewProjectDetection() {
  if (unlistenEvidence) {
    return;
  }

  try {
    unlistenEvidence = await onMessage(EventType.FEED_CHANGE, ({ data: event }) => {
      if (event.kind !== ChangeKind.enum.created) {
        return;
      }

      for (const project of newProjects) {
        if (
          isUnderDirectory({
            directory: event.path,
            base: project
          })
        ) {
          scheduleMarkerDetection(project);
        }
      }
    }).ready();
  } catch {
    // Project launch remains usable, and a later initializer can retry.
    unlistenEvidence = undefined;
  }
}

export function armNewProjectDetection(project: string) {
  newProjects.add(project);
}

export function disposeNewProjectDetection() {
  unlistenEvidence?.();
  unlistenEvidence = undefined;
  for (const timer of markerTimers.values()) {
    clearTimeout(timer);
  }
  markerTimers.clear();
  newProjects.clear();
}
