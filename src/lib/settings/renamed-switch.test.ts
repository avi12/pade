import { describe, expect, it } from "vitest";

import { Settings } from "@/lib/types/settings";

function prefsOf(stored: Record<string, unknown>) {
  return Settings.parse({
    roots: [],
    defaultAgent: null,
    projectAgents: {},
    prefs: stored
  }).prefs;
}

describe("the renamed presence switch", () => {
  it("stays on for whoever had it on", () => {
    expect(prefsOf({ workMoreWhileAway: true }).workMoreWhileHere).toBe(true);
    expect(prefsOf({ workMoreWhileAway: false }).workMoreWhileHere).toBe(false);
  });

  it("is the present setting once that was chosen", () => {
    const stored = {
      workMoreWhileAway: true,
      workMoreWhileHere: false
    };
    expect(prefsOf(stored).workMoreWhileHere).toBe(false);
    expect(prefsOf({}).workMoreWhileHere).toBeUndefined();
  });
});
