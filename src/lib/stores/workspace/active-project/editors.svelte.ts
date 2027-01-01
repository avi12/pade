// The one frontend home for "which editor is this project's?" (DRY/SSOT).
// Every surface that shows or launches the project's editor - the top-bar
// IdeMenu and the Change Feed's reveal - reads the ranked list from here, so
// the two can never drift apart (a top bar saying "VS Code" while the feed
// reveals in WebStorm). The backend `ide_suggest` owns the actual resolution
// (explicit per-project choice → rules → coverage ranking); this store owns the
// single cached fetch per project and the choose-editor write-through.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import type { Ide } from "@/lib/types/editor";
import { latestOnlyByKey } from "@/lib/util/async/latest-only";
import { settledValue } from "@/lib/util/async/settled";

/** Ranked editors per project directory - `editorsFor(project)[0]` is *the*
 *  project's editor, mirroring `ide_suggest`'s array-order contract. This is the
 *  ONLY reactive map here: `editorsFor` is read in the UI, so a completed fetch
 *  must re-render the surfaces showing it. */
const rankedByProject = new SvelteMap<string, Ide[]>();

/** One in-flight suggestion per project: simultaneous callers (the IdeMenu and
 *  the Change Feed mounting together) coalesce onto a single backend census
 *  instead of each running their own. A plain `Map`: reading it reactively made
 *  every completed fetch re-run the `$effect` that triggered it. */
const inFlight = new Map<string, Promise<void>>();

/** The newest fetch per project wins: one started before an invalidation lands
 *  stale and is dropped instead of publishing its old ranking. */
const settleRanking = latestOnlyByKey<string>();

/** The ranked editors for `project` - reactive; empty until resolved. */
export function editorsFor(project: string) {
  return rankedByProject.get(project) ?? [];
}

/** The first *windowed* (GUI, non-terminal) editor in a ranked list, or
 *  `undefined` when every candidate is a console editor. This is THE predicate
 *  for "which editor can reveal/open a file in a detached OS window": a console
 *  editor (Neovim/Vim/Helix) can't run detached, so surfaces with no terminal
 *  tab to route it into (the Change Feed reveal, the picker's open-in button)
 *  resolve their target through here rather than each re-deriving `!terminal`,
 *  so the reveal target can never drift between them. */
function firstWindowedEditor(editors: Ide[]) {
  return editors.find(editor => !editor.terminal);
}

/** Whether a ranked list has any windowed editor to open into. */
export function hasWindowedEditor(editors: Ide[]) {
  return firstWindowedEditor(editors) !== undefined;
}

/** The project's windowed editor - the first non-terminal editor in its ranked
 *  list (the store's per-project ranking, reactive). `fallback` covers the beat
 *  before a project's own census has resolved: a caller already holding a ranked
 *  list (a picker row's props) passes it so the button still resolves a target. */
export function windowedEditorFor({ path, fallback }: { path: string; fallback?: Ide[] }) {
  const resolved = firstWindowedEditor(editorsFor(path));
  if (resolved) {
    return resolved;
  }

  return fallback ? firstWindowedEditor(fallback) : undefined;
}

async function fetchEditors(project: string) {
  const answer = await settleRanking({
    key: project,
    promise: settledValue({
      promise: sendMessage(Command.IDE_SUGGEST, { cwd: project }),
      fallback: []
    }),
    isCurrent: () => true
  });
  if (answer.isFresh) {
    rankedByProject.set(project, answer.value);
  }
}

/** Forget the project's in-flight census: what it reads (the prefs, the
 *  language mix) has changed, so the next refresh starts a fresh one and the
 *  old one's answer is dropped. Every change source calls this first. */
export function invalidateEditors(project: string) {
  inFlight.delete(project);
}

/** Re-resolve the project's editors now (project switch, app visibility
 *  regained, an explicit choice saved). Coalesces with a fetch already in
 *  flight for the same project, unless it was invalidated. */
export function refreshEditors(project: string) {
  const running = inFlight.get(project);
  if (running) {
    return running;
  }

  const pendingFetch = fetchEditors(project);
  inFlight.set(project, pendingFetch);

  async function forgetWhenSettled() {
    await pendingFetch;
    const isStillInFlight = inFlight.get(project) === pendingFetch;
    if (isStillInFlight) {
      inFlight.delete(project);
    }
  }

  queueMicrotask(async () => await forgetWhenSettled());
  return pendingFetch;
}

/** Persist an explicit editor pick for the project, then re-resolve, so every
 *  surface reading this store sees the choice win at once. */
export async function chooseEditor({ project, editorId }: { project: string; editorId: string }) {
  try {
    await sendSettingsMessage(Command.IDE_CHOOSE_EDITOR, {
      cwd: project,
      id: editorId
    });
  } catch (error) {
    // The pick didn't persist; the current ranking is still valid as-is.
    console.warn("pade: could not save the project's editor choice", error);
    return;
  }

  invalidateEditors(project);
  await refreshEditors(project);
}
