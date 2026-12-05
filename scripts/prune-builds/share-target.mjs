// Every worktree under `.claude/worktrees` builds into one shared dir, apart
// from the dev app's `target/`: cargo reads config from the folders above its
// working directory. `.cargo/config.toml` keeps the checkouts from reusing each
// other's builds.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { SHARED_TARGET_NAME, worktreesDirectory } from "./layout.mjs";

const CONFIGURATION = `# Written by scripts/prune-builds.mjs - edits are overwritten.
[build]
target-dir = "../../src-tauri/target/${SHARED_TARGET_NAME}"
`;

export function shareWorktreeTarget(root) {
  const file = join(worktreesDirectory(root), ".cargo", "config.toml");
  const isCurrent = existsSync(file) && readFileSync(file, "utf8") === CONFIGURATION;
  if (isCurrent) {
    return;
  }

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, CONFIGURATION);
}
