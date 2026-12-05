// Remove build output and agent worktrees nothing will use again (docs/releasing.md).
//
//   node scripts/prune-builds.mjs [--dry-run] [--builds-only] [--budget-seconds=<n>]
//
// Works on the main checkout, from any of its worktrees. `bun run app` runs the
// builds half before starting, within a budget; a release runs all of it.
import { dirname, resolve } from "node:path";

import { git } from "./prune-builds/git.mjs";
import { prune } from "./prune-builds/prune.mjs";
import { shareWorktreeTarget } from "./prune-builds/share-target.mjs";
import { createTally } from "./prune-builds/sweep.mjs";

const BYTES_PER_GIGABYTE = 1e9;
const MILLISECONDS_PER_SECOND = 1000;
const SHOWN_SKIPS = 5;
const BUDGET_FLAG = "--budget-seconds=";

const options = process.argv.slice(2);
const IS_DRY_RUN = options.includes("--dry-run");
const budget = options.find(option => option.startsWith(BUDGET_FLAG))?.slice(BUDGET_FLAG.length);
const startedAt = Date.now();

const current = resolve(import.meta.dirname, "..");
const commonDirectory = git({
  directory: current,
  args: ["rev-parse", "--path-format=absolute", "--git-common-dir"]
}).trim();
const root = dirname(resolve(commonDirectory));

function gigabytes(bytes) {
  return `${(bytes / BYTES_PER_GIGABYTE).toFixed(2)} GB`;
}

const tally = createTally({
  isDryRun: IS_DRY_RUN,
  deadline: budget ? startedAt + Number.parseFloat(budget) * MILLISECONDS_PER_SECOND : undefined
});
const { kept, removed } = await prune({
  root,
  current,
  tally,
  isBuildsOnly: options.includes("--builds-only")
});

// After the prune, which may have removed the last worktree in the way.
const blocking = IS_DRY_RUN ? 0 : shareWorktreeTarget(root);
if (blocking > 0) {
  console.log(`  shared build dir waits for ${blocking} older worktree(s)`);
}

let total = 0;
for (const [category, bytes] of tally.bytes) {
  total += bytes;
  console.log(`  ${category}: ${gigabytes(bytes)}`);
}

if (IS_DRY_RUN) {
  for (const line of kept) {
    console.log(`  kept ${line}`);
  }

  console.log(`  would remove worktrees: ${removed.join(", ") || "none"}`);
}

for (const { path, code } of tally.skipped.slice(0, SHOWN_SKIPS)) {
  console.log(`  skipped (${String(code)}) ${String(path)}`);
}

if (tally.skipped.length > SHOWN_SKIPS) {
  console.log(`  and ${tally.skipped.length - SHOWN_SKIPS} more skipped`);
}

const seconds = ((Date.now() - startedAt) / MILLISECONDS_PER_SECOND).toFixed(1);
const verb = IS_DRY_RUN ? "would free" : "freed";
const rest = tally.isOutOfTime ? ", the rest next time" : "";
console.log(`prune-builds: ${verb} ${gigabytes(total)} in ${seconds}s${rest}`);
