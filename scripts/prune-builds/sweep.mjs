// Deleting without ever following a junction or symlink, counting what is freed
// (a hardlinked file only once its last link goes), skipping what is locked.
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

/** One run's running total. */
export function createTally({ isDryRun, deadline = Number.POSITIVE_INFINITY }) {
  return {
    isDryRun,
    deadline,
    bytes: new Map(),
    seenLinks: new Map(),
    skipped: [],
    isOutOfTime: false
  };
}

/** True while `path` is a real folder reached through no junction or symlink. */
export function isPlainDirectory(path) {
  try {
    const isDirectory = lstatSync(path).isDirectory();
    return isDirectory && realpathSync.native(path).toLowerCase() === resolve(path).toLowerCase();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      return false;
    }

    throw error;
  }
}

function attempt({ tally, path, action }) {
  if (tally.isDryRun) {
    return true;
  }

  try {
    action(path);
    return true;
  } catch (error) {
    tally.skipped.push({
      path,
      code: error.code
    });
    return false;
  }
}

function freedBytes({ tally, stats }) {
  const links = Number(stats.nlink);
  const seen = (tally.seenLinks.get(stats.ino) ?? 0) + 1;
  tally.seenLinks.set(stats.ino, seen);
  // A real run sees the count drop with each unlink; a dry run counts links.
  const isLastLink = tally.isDryRun ? seen >= links : links <= 1;
  return isLastLink ? Number(stats.size) : 0;
}

function remove({ tally, path, category }) {
  let stats;
  try {
    stats = lstatSync(path, { bigint: true });
  } catch (error) {
    tally.skipped.push({
      path,
      code: error.code
    });
    return;
  }

  // A junction reports as a symlink: only the link itself goes.
  if (stats.isSymbolicLink()) {
    attempt({
      tally,
      path,
      action: unlinkSync
    });
    return;
  }

  if (stats.isDirectory()) {
    // `fingerprint` sorts before `out`, so a half-removed unit reads as unbuilt.
    for (const name of readdirSync(path).sort()) {
      remove({
        tally,
        path: join(path, name),
        category
      });
    }

    attempt({
      tally,
      path,
      action: rmdirSync
    });
    return;
  }

  const bytes = freedBytes({
    tally,
    stats
  });
  const isGone = attempt({
    tally,
    path,
    action: unlinkSync
  });
  if (isGone) {
    tally.bytes.set(category, (tally.bytes.get(category) ?? 0) + bytes);
  }
}

/** Remove (or, in a dry run, measure) each path, until the deadline passes. */
export function sweep({ tally, paths, category }) {
  for (const path of paths) {
    if (Date.now() > tally.deadline) {
      tally.isOutOfTime = true;
      return;
    }

    remove({
      tally,
      path,
      category
    });
  }
}
