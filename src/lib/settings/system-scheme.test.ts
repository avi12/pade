import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

type Handler = (message: { data: unknown }) => unknown;

const backend = vi.hoisted(() => ({
  theme: Promise.withResolvers<string>(),
  handlers: new Array<Handler>(),
  isThemeAsked: false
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
  onMessage(_type: string, handler: Handler) {
    backend.handlers.push(handler);
    return fakeSubscription();
  },
  async sendMessage(command: string) {
    if (command === "window_theme") {
      backend.isThemeAsked = true;
      return await backend.theme.promise;
    }

    return [];
  }
}));
vi.mock("@/lib/settings/settings-requests", () => ({ async sendSettingsMessage() {} }));
vi.mock("@/lib/settings/settings.svelte", () => ({
  prefs: {},
  holdPrefsPatch() {},
  registerSettingsAdoptionEffect() {}
}));
vi.mock("@/lib/stores/ui/terminalSchemes.svelte", () => ({
  chosenTerminalScheme() {},
  async loadTerminalSchemes() {}
}));
vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener() {}
}));
const root = vi.hoisted(() => ({
  dataset: {},
  style: {
    setProperty() {},
    removeProperty() {}
  }
}));
vi.stubGlobal("document", {
  addEventListener() {},
  documentElement: root
});
vi.stubGlobal("addEventListener", () => {});

const { appearance, loadPrefs } = await import("@/lib/settings/prefs.svelte");

describe("system scheme", () => {
  it("keeps a native flip over the startup probe that answers after it", async () => {
    const loaded = loadPrefs();
    await vi.waitFor(() => expect(backend.isThemeAsked).toBe(true));
    await backend.handlers[0]({ data: "dark" });
    expect(appearance.scheme).toBe("dark");

    backend.theme.resolve("light");
    await loaded;
    expect(appearance.scheme).toBe("dark");
  });
});
