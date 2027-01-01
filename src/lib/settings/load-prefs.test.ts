import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

const backend = vi.hoisted(() => ({
  calls: new Array<string>(),
  theme: Promise.withResolvers<never>()
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    SETTINGS_GET: "settings_get",
    TERMINAL_SCHEMES: "terminal_schemes",
    WINDOW_THEME: "window_theme"
  },
  EventType: {
    THEME_CHANGED: "theme://changed"
  },
  onMessage() {
    backend.calls.push("listen");
    return fakeSubscription();
  },
  async sendMessage(command: string) {
    backend.calls.push(command);

    if (command === "window_theme") {
      return await backend.theme.promise;
    }

    return [];
  }
}));
vi.mock("@/lib/settings/settings-requests", () => ({
  async sendSettingsMessage(command: string) {
    backend.calls.push(command);
  }
}));
vi.mock("@/lib/settings/settings.svelte", () => ({
  prefs: {},
  registerSettingsAdoptionEffect() {}
}));
vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener() {}
}));
vi.stubGlobal("document", { addEventListener() {} });
vi.stubGlobal("addEventListener", () => {});

const { loadPrefs } = await import("@/lib/settings/prefs.svelte");

describe("loadPrefs", () => {
  it("reads the schemes beside the theme, and the settings only once both are in", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const loaded = loadPrefs();
    await vi.waitFor(() => expect(backend.calls).toContain("window_theme"));
    expect(backend.calls.indexOf("listen")).toBeLessThan(backend.calls.indexOf("window_theme"));
    expect(backend.calls).toContain("terminal_schemes");
    expect(backend.calls).not.toContain("settings_get");

    // A failed theme probe keeps the media query's answer, so nothing paints.
    backend.theme.reject(new Error("no native window"));
    await loaded;
    expect(backend.calls.at(-1)).toBe("settings_get");
  });
});
