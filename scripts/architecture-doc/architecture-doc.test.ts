import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { unnamedModules, unresolvedPaths } from "./architecture-doc";

const ARCHITECTURE_PATH = "ARCHITECTURE.md";

describe("unresolvedPaths", () => {
  it("resolves a path by any tail of a tracked file, braces expanded", () => {
    const files = ["src-tauri/src/agents/naming.rs", "src-tauri/src/agents/naming/tests.rs"];
    const doc = "| `agents/naming.rs` (+ `naming/{tests}.rs`) |";
    expect(
      unresolvedPaths({
        doc,
        files
      })
    ).toEqual([]);
  });

  it("reports a moved file with its line, and skips home folders and URLs", () => {
    const files = ["src/lib/util/url-pattern.ts"];
    const doc = "intro\n`src/lib/terminal/url-pattern.ts` `~/.claude/settings.json` `pty://x.ts`";
    expect(
      unresolvedPaths({
        doc,
        files
      })
    ).toEqual(["2: src/lib/terminal/url-pattern.ts"]);
  });
});

describe("unnamedModules", () => {
  it("counts a module named by a two-segment tail or its backticked name", () => {
    const files = ["src/lib/a/b/first.ts", "src/lib/a/second.svelte", "src/lib/a/third.ts", "src/lib/a/third.test.ts"];
    const doc = "`b/first.ts` and `second`";
    expect(
      unnamedModules({
        doc,
        files
      })
    ).toEqual(["src/lib/a/third.ts"]);
  });
});

describe("ARCHITECTURE.md", () => {
  const doc = readFileSync(ARCHITECTURE_PATH, "utf8");
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .trim()
    .split("\n");

  it("names only files the tree holds", () => {
    expect(
      unresolvedPaths({
        doc,
        files
      })
    ).toEqual([]);
  });

  it("names every frontend module", () => {
    expect(
      unnamedModules({
        doc,
        files
      })
    ).toEqual([]);
  });
});
