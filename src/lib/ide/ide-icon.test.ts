import { describe, expect, it } from "vitest";

import { ideBrand, ideIcon, IdeId } from "@/lib/ide/ide-icon";

describe("ideIcon", () => {
  it("maps each detected editor id to its brand mark", () => {
    expect(ideIcon("vscode")).toBe("vscode");
    expect(ideIcon("cursor")).toBe("cursor");
    expect(ideIcon("zed")).toBe("zed");
    expect(ideIcon("sublime")).toBe("sublime");
    expect(ideIcon("visualstudio")).toBe("visualstudio");
    expect(ideIcon("androidstudio")).toBe("androidstudio");
  });

  it("gives each JetBrains product its own official mark", () => {
    expect(ideIcon("webstorm")).toBe("webstorm");
    expect(ideIcon("idea")).toBe("idea");
    expect(ideIcon("pycharm")).toBe("pycharm");
    expect(ideIcon("rustrover")).toBe("rustrover");
    expect(ideIcon("rider")).toBe("rider");
    expect(ideIcon("clion")).toBe("clion");
    expect(ideIcon("phpstorm")).toBe("phpstorm");
    expect(ideIcon("rubymine")).toBe("rubymine");
  });

  it("resolves user-added editors by their `added-<basename>` id", () => {
    expect(ideIcon("added-webstorm64")).toBe("webstorm");
    expect(ideIcon("added-cursor")).toBe("cursor");
    expect(ideIcon("added-sublime_text")).toBe("sublime");
  });

  it("sends console editors to the terminal mark", () => {
    expect(ideIcon("added-nvim")).toBe("terminal");
    expect(ideIcon("added-vim")).toBe("terminal");
    expect(ideIcon("added-hx")).toBe("terminal");
  });

  it("falls back to the generic code glyph for an unknown editor", () => {
    expect(ideIcon("added-notepad++")).toBe("code");
    expect(ideIcon("something-else")).toBe("code");
  });
});

describe("ideBrand", () => {
  it("keys each JetBrains product to its own tint despite the shared mark", () => {
    expect(ideBrand("webstorm")).toBe(IdeId.WEB_STORM);
    expect(ideBrand("rider")).toBe(IdeId.RIDER);
    expect(ideBrand("added-pycharm64")).toBe(IdeId.PY_CHARM);
  });

  it("resolves user-added aliases to the canonical editor id", () => {
    expect(ideBrand("added-code - insiders")).toBe(IdeId.VS_CODE);
    expect(ideBrand("added-sublime_text")).toBe(IdeId.SUBLIME);
    expect(ideBrand("added-devenv")).toBe(IdeId.VISUAL_STUDIO);
  });

  it("leaves console and unknown editors untinted", () => {
    expect(ideBrand("added-nvim")).toBeUndefined();
    expect(ideBrand("added-notepad++")).toBeUndefined();
    expect(ideBrand("something-else")).toBeUndefined();
  });
});

const EDITOR_REGISTRY_PATH = "/src-tauri/src/workspace/ide/editor_registry.rs";
const EDITOR_REGISTRY: Record<string, string> = import.meta.glob("/src-tauri/src/workspace/ide/editor_registry.rs", {
  query: "?raw",
  import: "default",
  eager: true
});
const RUST_EDITOR_ID = /\bid: "([^"]+)"/g;

describe("IdeId", () => {
  it("names only editors the Rust launcher registry detects", () => {
    const source = EDITOR_REGISTRY[EDITOR_REGISTRY_PATH] ?? "";
    const rustIds = new Set(Array.from(source.matchAll(RUST_EDITOR_ID), ([, id]) => id));
    expect(Object.values(IdeId).filter(id => !rustIds.has(id))).toEqual([]);
  });
});
