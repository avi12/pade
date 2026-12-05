// Where PADE's build leftovers live, and how long each kind is left alone.
import { join } from "node:path";

/** Builds kept per kind of unit: the current one and the one before it. */
export const KEPT_UNITS = 2;
/** Incremental dirs kept per crate: dev, test, check and clippy hash apart. */
export const KEPT_INCREMENTAL = 6;
export const MILLISECONDS_PER_HOUR = 3_600_000;
const HOURS_PER_DAY = 24;
/** A worktree touched more recently than this counts as in use. */
export const WORKTREE_IDLE_MILLISECONDS = HOURS_PER_DAY * MILLISECONDS_PER_HOUR;
const LEGACY_IDLE_DAYS = 7;
/** Files cargo no longer writes go once nothing has touched them this long. */
export const LEGACY_IDLE_MILLISECONDS = LEGACY_IDLE_DAYS * HOURS_PER_DAY * MILLISECONDS_PER_HOUR;

export const SHARED_TARGET_NAME = "worktree-check";
export const AGENT_PREFIX = "agent-";
export const BRANCH_PREFIX = "worktree-";
export const TRASH_PREFIX = ".trash-";

export const Category = Object.freeze({
  staleUnits: "old build units",
  incremental: "old incremental builds",
  legacy: "files cargo no longer writes",
  worktreeTarget: "idle worktree build dirs",
  worktree: "finished worktrees",
  orphan: "half-removed worktrees"
});

export function worktreesDirectory(root) {
  return join(root, ".claude", "worktrees");
}

/** Every cargo profile dir the main checkout and the shared agent dir write. */
export function profileDirectories(root) {
  const target = join(root, "src-tauri", "target");
  return [target, join(target, SHARED_TARGET_NAME)].flatMap(directory => [
    join(directory, "debug"),
    join(directory, "release")
  ]);
}
