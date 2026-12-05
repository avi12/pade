// Which agent worktrees are finished: unlocked, idle, clean (untracked and
// unknown ignored files included) and holding no commit `origin/main` lacks.
import { existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { git, lines } from "./git.mjs";
import {
  AGENT_PREFIX,
  BRANCH_PREFIX,
  Category,
  TRASH_PREFIX,
  WORKTREE_IDLE_MILLISECONDS,
  worktreesDirectory
} from "./layout.mjs";
import { isPlainDirectory, sweep } from "./sweep.mjs";

const MAIN_BRANCH = "origin/main";
/** Ignored folders a build or a check recreates. */
const REBUILDABLE_PREFIXES = [
  "dist/",
  "release/",
  "src-tauri/target/",
  "src-tauri/gen/",
  ".svelte-check/",
  ".vite/",
  ".fallow/",
  ".verify/"
];
const INSTALLED_FOLDER = /(^|\/)node_modules\//;
const STATUS_PREFIX_LENGTH = 3;
const IGNORED_MARK = "!! ";

export function isRebuildable(relativePath) {
  return INSTALLED_FOLDER.test(relativePath) || REBUILDABLE_PREFIXES.some(prefix => relativePath.startsWith(prefix));
}

export function isSamePath({ left, right }) {
  return resolve(left).toLowerCase() === resolve(right).toLowerCase();
}

export function listWorktrees(root) {
  const output = git({
    directory: root,
    args: ["worktree", "list", "--porcelain"]
  });
  return output
    .split("\n\n")
    .filter(Boolean)
    .map(block => {
      const fields = new Map(
        lines(block).map(line => {
          const [name, ...rest] = line.split(" ");
          return [name, rest.join(" ")];
        })
      );
      return {
        path: resolve(fields.get("worktree")),
        head: fields.get("HEAD"),
        branch: fields.get("branch")?.replace("refs/heads/", ""),
        isLocked: fields.has("locked")
      };
    });
}

/** The agent worktrees under `.claude/worktrees`, the running one left out. */
export function agentWorktrees({ root, current }) {
  return listWorktrees(root).filter(
    ({ path }) =>
      isSamePath({
        left: dirname(path),
        right: worktreesDirectory(root)
      }) &&
      basename(path).startsWith(AGENT_PREFIX) &&
      !isSamePath({
        left: path,
        right: current
      }) &&
      isPlainDirectory(path)
  );
}

/** When anything last happened in a worktree: a git command, or a build. */
export function lastActivity(path) {
  const gitDirectory = readFileSync(join(path, ".git"), "utf8").replace("gitdir:", "").trim();
  const traces = [
    path,
    join(gitDirectory, "index"),
    join(gitDirectory, "HEAD"),
    join(gitDirectory, "logs", "HEAD"),
    join(path, "src-tauri", "target", "debug")
  ];
  return Math.max(...traces.filter(trace => existsSync(trace)).map(trace => statSync(trace).mtimeMs));
}

/** An ignored file the harness copied in, still the same as the main checkout's. */
function isCopyOfMain({ root, path, relativePath }) {
  const original = join(root, relativePath);
  const copy = join(path, relativePath);
  const isFile = existsSync(original) && statSync(copy).isFile();
  return isFile && readFileSync(copy).equals(readFileSync(original));
}

function isDisposable({ root, path, line }) {
  if (!line.startsWith(IGNORED_MARK)) {
    return false;
  }

  const relativePath = line.slice(STATUS_PREFIX_LENGTH);
  return (
    isRebuildable(relativePath) ||
    isCopyOfMain({
      root,
      path,
      relativePath
    })
  );
}

function uncommittedWork({ root, path }) {
  const status = git({
    directory: path,
    args: ["status", "--porcelain", "--untracked-files=all", "--ignored=matching"]
  });
  return lines(status).filter(
    line =>
      !isDisposable({
        root,
        path,
        line
      })
  );
}

function unmergedCommits({ path, head }) {
  const cherry = git({
    directory: path,
    args: ["cherry", MAIN_BRANCH, head]
  });
  // `cherry` skips merges, which can carry their own conflict resolutions.
  const merges = git({
    directory: path,
    args: ["rev-list", "--merges", `${MAIN_BRANCH}..${head}`]
  });
  return lines(cherry).filter(line => line.startsWith("+")).length + lines(merges).length;
}

/** Why a worktree stays, or null once it is finished. */
export function reasonToKeep({ root, worktree, now }) {
  if (worktree.isLocked) {
    return "locked";
  }

  if (now - lastActivity(worktree.path) < WORKTREE_IDLE_MILLISECONDS) {
    return "active in the last day";
  }

  const unmerged = unmergedCommits(worktree);
  if (unmerged > 0) {
    return `${unmerged} commit(s) not in ${MAIN_BRANCH}`;
  }

  const work = uncommittedWork({
    root,
    path: worktree.path
  });
  if (work.length > 0) {
    return `${work.length} uncommitted or unknown file(s), e.g. ${work[0].trim()}`;
  }

  return null;
}

/** Remove a finished worktree. Renaming it first fails while any process works
 *  inside it, and `git worktree remove` is only asked to forget the folder once
 *  it is gone: it can follow a junction when it deletes. */
export function removeWorktree({ root, worktree, tally }) {
  if (tally.isDryRun) {
    sweep({
      tally,
      paths: [worktree.path],
      category: Category.worktree
    });
    return;
  }

  const trash = join(dirname(worktree.path), `${TRASH_PREFIX}${basename(worktree.path)}`);
  try {
    renameSync(worktree.path, trash);
  } catch (error) {
    tally.skipped.push({
      path: worktree.path,
      code: error.code
    });
    return;
  }

  // Forget it before deleting: an interrupted delete leaves only a trash folder.
  git({
    directory: root,
    args: ["worktree", "remove", worktree.path]
  });

  if (worktree.branch?.startsWith(BRANCH_PREFIX)) {
    git({
      directory: root,
      args: ["branch", "-D", worktree.branch]
    });
  }

  sweep({
    tally,
    paths: [trash],
    category: Category.worktree
  });
}
