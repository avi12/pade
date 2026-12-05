// Every worktree under `.claude/worktrees` builds into one shared dir, apart
// from the dev app's `target/`: cargo reads config from the folders above its
// working directory. The tracked `.cargo/config.toml` keeps the checkouts from
// reusing each other's builds, so nothing is shared while a worktree lacks it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { SHARED_TARGET_NAME, worktreesDirectory } from "./layout.mjs";
import { isSamePath, listWorktrees } from "./worktrees.mjs";

const CONFIGURATION = `# Written by scripts/prune-builds.mjs - edits are overwritten.
[build]
target-dir = "../../src-tauri/target/${SHARED_TARGET_NAME}"
`;

/** The worktrees whose commit predates the tracked guard. */
function unguardedWorktrees(root) {
  return listWorktrees(root).filter(
    ({ path }) =>
      isSamePath({
        left: dirname(path),
        right: worktreesDirectory(root)
      }) &&
      existsSync(path) &&
      !existsSync(join(path, ".cargo", "config.toml"))
  );
}

/** Share the target dir, or stop sharing it. Answers how many worktrees block it. */
export function shareWorktreeTarget(root) {
  const file = join(worktreesDirectory(root), ".cargo", "config.toml");
  const blocking = unguardedWorktrees(root).length;
  if (blocking > 0) {
    rmSync(file, { force: true });
    return blocking;
  }

  const isCurrent = existsSync(file) && readFileSync(file, "utf8") === CONFIGURATION;
  if (!isCurrent) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, CONFIGURATION);
  }

  return blocking;
}
