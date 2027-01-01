import { createVersionedAdopter, replaceRecord } from "@/lib/settings/settings-state";
import type { Prefs, Settings } from "@/lib/types/settings";

export const prefs = $state<Prefs>({});
export const settings = $state<Settings>({
  roots: [],
  defaultAgent: null,
  projectAgents: {},
  recentProjects: [],
  pinnedProjects: [],
  ownedWorkspaces: [],
  labels: {},
  workspaceLastUsed: {},
  prefs
});

/** Pref changes applied but not yet answered by their own settings reply, oldest
 *  first. Each adopted reply is laid under them, so a reply to a request queued
 *  before a change never rolls the UI back to the old value. Bookkeeping, never
 *  rendered. */
const heldPrefsPatches: Partial<Prefs>[] = [];

/** Apply `patch` to `prefs` now and keep it over every adopted reply until the
 *  returned release is called, once the request carrying it has settled. */
export function holdPrefsPatch(patch: Partial<Prefs>) {
  heldPrefsPatches.push(patch);
  Object.assign(prefs, patch);
  return function release() {
    const index = heldPrefsPatches.indexOf(patch);
    if (index !== -1) {
      heldPrefsPatches.splice(index, 1);
    }
  };
}

function noAdoptionEffect() {}
let afterAdopt: () => void = noAdoptionEffect;

function replaceSettings(fresh: Settings) {
  replaceRecord({
    target: prefs,
    fresh: Object.assign({}, fresh.prefs, ...heldPrefsPatches)
  });
  replaceRecord({
    target: settings,
    fresh: {
      ...fresh,
      prefs
    }
  });
  afterAdopt();
}

const settingsVersions = createVersionedAdopter<Settings>({ adopt: replaceSettings });

export function registerSettingsAdoptionEffect(effect: () => void) {
  afterAdopt = effect;
}

export function beginSettingsRequest() {
  return settingsVersions.begin();
}

export function adoptSettings({ fresh, version }: { fresh: Settings; version: number }) {
  return settingsVersions.adopt({
    fresh,
    version
  });
}
