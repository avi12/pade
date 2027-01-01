import { describe, expect, it } from "vitest";

import { adoptSettings, beginSettingsRequest, holdPrefsPatch, prefs } from "@/lib/settings/settings.svelte";
import type { Settings } from "@/lib/types/settings";
import { ThemeMode } from "@/lib/types/theme";

function settingsWith(prefsValue: Settings["prefs"]) {
  const fresh: Settings = {
    roots: [],
    defaultAgent: null,
    projectAgents: {},
    recentProjects: [],
    pinnedProjects: [],
    ownedWorkspaces: [],
    labels: {},
    workspaceLastUsed: {},
    prefs: prefsValue
  };
  return fresh;
}

describe("holdPrefsPatch", () => {
  it("keeps a pending change over a reply queued before it, until its own reply lands", () => {
    const olderRequest = beginSettingsRequest();
    const release = holdPrefsPatch({ themeMode: ThemeMode.enum.dark });
    const ownRequest = beginSettingsRequest();

    adoptSettings({
      fresh: settingsWith({ themeMode: ThemeMode.enum.light }),
      version: olderRequest
    });
    expect(prefs.themeMode).toBe(ThemeMode.enum.dark);

    release();
    adoptSettings({
      fresh: settingsWith({ themeMode: ThemeMode.enum.dark }),
      version: ownRequest
    });
    expect(prefs.themeMode).toBe(ThemeMode.enum.dark);

    adoptSettings({
      fresh: settingsWith({ themeMode: ThemeMode.enum.light }),
      version: beginSettingsRequest()
    });
    expect(prefs.themeMode).toBe(ThemeMode.enum.light);
  });
});
