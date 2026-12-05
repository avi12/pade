// One pruning pass over a checkout: its build dirs and, unless only builds were
// asked for, its agent worktrees.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { planProfile } from "./cargo-artifacts.mjs";
import { holdCargoLocks } from "./cargo-lock.mjs";
import { Category, profileDirectories, WORKTREE_IDLE_MILLISECONDS } from "./layout.mjs";
import { judgeOrphans } from "./orphans.mjs";
import { isPlainDirectory, sweep } from "./sweep.mjs";
import { agentWorktrees, lastActivity, reasonToKeep, removeWorktree } from "./worktrees.mjs";

/** Run `work` on a profile dir unless cargo is building in it. A dry run takes
 *  no lock: it must not make a build wait. */
async function whileUnused({ profile, tally, work }) {
  if (tally.isDryRun) {
    work();
    return;
  }

  const lock = await holdCargoLocks(profile);
  try {
    if (lock.isHeld) {
      work();
    } else {
      tally.skipped.push({
        path: profile,
        code: "BUILDING"
      });
    }
  } finally {
    await lock.release();
  }
}

async function pruneProfiles({ root, tally }) {
  const sourceDirectory = join(root, "src-tauri");
  for (const profile of profileDirectories(root).filter(path => isPlainDirectory(path))) {
    function plan() {
      return planProfile({
        profile,
        sourceDirectory
      });
    }

    const isTidy = plan().length === 0;
    if (isTidy) {
      continue;
    }

    // Planned again under the lock: a build may have finished in between.
    await whileUnused({
      profile,
      tally,
      work() {
        for (const { category, paths } of plan()) {
          sweep({
            tally,
            paths,
            category
          });
        }
      }
    });
  }
}

/** An unfinished but idle worktree keeps its files and loses its own build dir. */
async function dropWorktreeTarget({ worktree, tally, now }) {
  const target = join(worktree.path, "src-tauri", "target");
  const isIdle = now - lastActivity(worktree.path) >= WORKTREE_IDLE_MILLISECONDS;
  const isOffLimits = worktree.isLocked || !isIdle || !isPlainDirectory(target);
  if (isOffLimits) {
    return;
  }

  const profiles = ["debug", "release"].map(name => join(target, name)).filter(path => existsSync(path));
  const locks = await Promise.all(tally.isDryRun ? [] : profiles.map(profile => holdCargoLocks(profile)));
  const isUnused = locks.every(({ isHeld }) => isHeld);
  // A lock file can't be removed while it is held.
  await Promise.all(locks.map(lock => lock.release()));

  if (isUnused) {
    sweep({
      tally,
      paths: [target],
      category: Category.worktreeTarget
    });
  }
}

async function pruneWorktrees({ root, current, tally, now }) {
  const kept = [];
  const removed = [];
  const worktrees = agentWorktrees({
    root,
    current
  });
  for (const worktree of worktrees) {
    if (Date.now() > tally.deadline) {
      break;
    }

    const reason = reasonToKeep({
      root,
      worktree,
      now
    });
    if (reason) {
      kept.push(`${basename(worktree.path)}: ${reason}`);
      await dropWorktreeTarget({
        worktree,
        tally,
        now
      });
    } else {
      removed.push(basename(worktree.path));
      removeWorktree({
        root,
        worktree,
        tally
      });
    }
  }

  for (const { path, reason } of judgeOrphans({
    root,
    now
  })) {
    if (reason) {
      kept.push(`${basename(path)}: ${reason}`);
    } else {
      removed.push(basename(path));
      sweep({
        tally,
        paths: [path],
        category: Category.orphan
      });
    }
  }

  return {
    kept,
    removed
  };
}

export async function prune({ root, current, tally, isBuildsOnly, now = Date.now() }) {
  await pruneProfiles({
    root,
    tally
  });

  if (isBuildsOnly) {
    return {
      kept: [],
      removed: []
    };
  }

  return pruneWorktrees({
    root,
    current,
    tally,
    now
  });
}
