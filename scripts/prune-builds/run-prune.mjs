// The pruning other scripts hook in. A child process, its status ignored: a
// failed prune never stops a dev server or a release.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const PRUNE_SCRIPT = join(import.meta.dirname, "..", "prune-builds.mjs");

export function runPrune(options = []) {
  spawnSync(process.execPath, [PRUNE_SCRIPT, ...options], { stdio: "inherit" });
}
