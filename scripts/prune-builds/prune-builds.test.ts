// Deletion is exercised on throwaway fixtures only: a temp profile dir and a
// temp repository with its own origin.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { pastNewest, planProfile, supersededSessions, unitGroup } from "./cargo-artifacts.mjs";
import { holdCargoLocks } from "./cargo-lock.mjs";
import { git } from "./git.mjs";
import { Category, KEPT_UNITS, MILLISECONDS_PER_HOUR } from "./layout.mjs";
import { prune } from "./prune.mjs";
import { shareWorktreeTarget } from "./share-target.mjs";
import { createTally, sweep } from "./sweep.mjs";

const TWO_DAYS_HOURS = 48;
const FIXTURE_TIMEOUT = 60_000;
const fixtures: string[] = [];

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pade-prune-"));
  fixtures.push(directory);
  return directory;
}

function file({ path, text = "content", ageHours = 0 }: { path: string; text?: string; ageHours?: number }) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  const when = new Date(Date.now() - ageHours * MILLISECONDS_PER_HOUR);
  utimesSync(path, when, when);
  return path;
}

function unit({ profile, hash, ageHours }: { profile: string; hash: string; ageHours: number }) {
  const directory = join(profile, "build", "pade", hash);
  file({
    path: join(directory, "fingerprint", "lib-pade_lib.json"),
    text: JSON.stringify({
      profile: 1,
      features: "[]",
      path: 2,
      deps: []
    })
  });
  file({
    path: join(directory, "fingerprint", "invoked.timestamp"),
    ageHours
  });
  file({ path: join(directory, "out", "libpade_lib.rlib") });
  return directory;
}

afterAll(() => {
  for (const directory of fixtures) {
    rmSync(directory, {
      recursive: true,
      force: true
    });
  }
});

describe("pastNewest", () => {
  it("keeps the newest of each group", () => {
    const items = [1, 2, 3, 4].map(builtAt => ({
      group: builtAt > 3 ? "other" : "one",
      builtAt
    }));
    expect(
      pastNewest({
        items,
        kept: 2
      }).map(item => item.builtAt)
    ).toEqual([1]);
  });
});

describe("unitGroup", () => {
  function group({ dependency, isMember }: { dependency: number; isMember: boolean }) {
    return unitGroup({
      packageName: "serde",
      kind: "run-build-script",
      fingerprint: {
        profile: 0,
        features: "",
        path: 0,
        deps: [[dependency]]
      },
      isMember
    });
  }

  it("tells a dependency's versions apart and groups a member's", () => {
    expect(
      group({
        dependency: 1,
        isMember: false
      })
    ).not.toBe(
      group({
        dependency: 2,
        isMember: false
      })
    );
    expect(
      group({
        dependency: 1,
        isMember: true
      })
    ).toBe(
      group({
        dependency: 2,
        isMember: true
      })
    );
  });
});

describe("supersededSessions", () => {
  it("keeps the newest finished session over a newer unfinished one", () => {
    const sessions = [
      {
        name: "s-old",
        builtAt: 1
      },
      {
        name: "s-done",
        builtAt: 2
      },
      {
        name: "s-new-working",
        builtAt: 3
      }
    ];
    expect(supersededSessions(sessions).map(session => session.name)).toEqual(["s-new-working", "s-old"]);
  });
});

describe("planProfile", () => {
  it("drops units past the kept count and abandoned legacy files", () => {
    const profile = fixture();
    const units = Array.from({ length: KEPT_UNITS + 1 }, (_, i) =>
      unit({
        profile,
        hash: `${i}`.repeat(16),
        ageHours: i
      })
    );
    const legacy = join(profile, "deps");
    mkdirSync(legacy);
    const later = Date.now() + TWO_DAYS_HOURS * TWO_DAYS_HOURS * MILLISECONDS_PER_HOUR;

    const plan = planProfile({
      profile,
      sourceDirectory: profile,
      now: later
    });
    expect(plan).toEqual([
      {
        category: Category.staleUnits,
        paths: [units.at(-1)]
      },
      {
        category: Category.legacy,
        paths: [legacy]
      }
    ]);
  });
});

describe("sweep", () => {
  it("removes a junction without touching what it points to, and a dry run removes nothing", () => {
    const outside = file({ path: join(fixture(), "precious.txt") });
    const doomed = fixture();
    file({ path: join(doomed, "a.txt") });
    symlinkSync(dirname(outside), join(doomed, "link"), "junction");

    for (const isDryRun of [true, false]) {
      const tally = createTally({ isDryRun });
      sweep({
        tally,
        paths: [doomed],
        category: Category.legacy
      });
      expect(tally.bytes.get(Category.legacy)).toBe("content".length);
      expect(existsSync(doomed)).toBe(isDryRun);
    }

    expect(existsSync(outside)).toBe(true);
  });
});

describe.runIf(process.platform === "win32")("holdCargoLocks", () => {
  it("fails while another holder has the profile", { timeout: FIXTURE_TIMEOUT }, async () => {
    const profile = fixture();
    file({
      path: join(profile, ".cargo-lock"),
      text: ""
    });
    const first = await holdCargoLocks(profile);
    const second = await holdCargoLocks(profile);
    await second.release();
    await first.release();
    expect([first.isHeld, second.isHeld]).toEqual([true, false]);
  });
});

describe("prune worktrees", () => {
  it("removes only the finished worktree", { timeout: FIXTURE_TIMEOUT }, async () => {
    const base = fixture();
    const origin = join(base, "origin.git");
    const root = join(base, "checkout");
    function run({ directory = root, command }: { directory?: string; command: string }) {
      return git({
        directory,
        args: command.split(" ")
      });
    }

    mkdirSync(root);
    run({
      directory: base,
      command: `init --bare -b main ${origin}`
    });
    run({
      directory: base,
      command: `clone ${origin} ${root}`
    });
    run({ command: "config user.email test@example.com" });
    run({ command: "config user.name Test" });
    file({
      path: join(root, ".gitignore"),
      text: "node_modules/\n*.local\n.claude/worktrees/\n"
    });
    run({ command: "add ." });
    run({ command: "commit -m base" });
    run({ command: "push origin HEAD:main" });

    function add(name: string) {
      const path = join(root, ".claude", "worktrees", `agent-${name}`);
      run({ command: `worktree add -b worktree-agent-${name} ${path} main` });
      return path;
    }

    const finished = add("finished");
    const precious = file({ path: join(base, "elsewhere", "precious.txt") });
    mkdirSync(join(finished, "node_modules"));
    symlinkSync(dirname(precious), join(finished, "node_modules", "linked"), "junction");
    const untracked = add("untracked");
    file({ path: join(untracked, "notes.txt") });
    const ignored = add("ignored");
    file({ path: join(ignored, "secret.local") });
    const unmerged = add("unmerged");
    file({ path: join(unmerged, "work.txt") });
    run({
      directory: unmerged,
      command: "add ."
    });
    run({
      directory: unmerged,
      command: "commit -m unmerged"
    });

    const later = Date.now() + TWO_DAYS_HOURS * MILLISECONDS_PER_HOUR;
    const { removed } = await prune({
      root,
      current: root,
      tally: createTally({ isDryRun: false }),
      isBuildsOnly: false,
      now: later
    });

    expect(removed).toEqual(["agent-finished"]);
    expect([finished, untracked, ignored, unmerged].map(path => existsSync(path))).toEqual([false, true, true, true]);
    expect(existsSync(precious)).toBe(true);
    const branches = run({ command: "branch --list worktree-*" });
    expect(branches).not.toContain("agent-finished");
    expect(branches).toContain("agent-unmerged");

    // Three kept worktrees predate the guard; sharing starts once they have it.
    const shared = join(root, ".claude", "worktrees", ".cargo", "config.toml");
    expect(shareWorktreeTarget(root)).toBe(3);
    expect(existsSync(shared)).toBe(false);
    for (const path of [untracked, ignored, unmerged]) {
      file({ path: join(path, ".cargo", "config.toml") });
    }

    expect(shareWorktreeTarget(root)).toBe(0);
    expect(existsSync(shared)).toBe(true);
  });
});
