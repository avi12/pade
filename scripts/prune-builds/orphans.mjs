// Folders a worktree removal left half done: git no longer knows them. One goes
// only when every file it still holds is content the repository already has.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { git, lines } from "./git.mjs";
import { AGENT_PREFIX, TRASH_PREFIX, WORKTREE_IDLE_MILLISECONDS, worktreesDirectory } from "./layout.mjs";
import { isPlainDirectory } from "./sweep.mjs";
import { isRebuildable, isSamePath, listWorktrees } from "./worktrees.mjs";

const MISSING_MARK = " missing";

function agentFolders(root) {
  const directory = worktreesDirectory(root);
  if (!existsSync(directory)) {
    return [];
  }

  return readdirSync(directory)
    .filter(name => name.startsWith(AGENT_PREFIX) || name.startsWith(TRASH_PREFIX))
    .map(name => resolve(directory, name))
    .filter(path => isPlainDirectory(path));
}

/** The files in `folder` that nothing would recreate; links are not followed. */
function keptFiles({ folder, relative = "" }) {
  const found = [];
  for (const entry of readdirSync(join(folder, relative), { withFileTypes: true })) {
    const path = `${relative}${entry.name}`;
    const isFolder = entry.isDirectory();
    const isPassedOver = entry.isSymbolicLink() || isRebuildable(isFolder ? `${path}/` : path);
    if (isPassedOver) {
      continue;
    }

    if (isFolder) {
      found.push(
        ...keptFiles({
          folder,
          relative: `${path}/`
        })
      );
    } else {
      found.push(path);
    }
  }

  return found;
}

function unknownFiles({ root, folder }) {
  const files = keptFiles({ folder });
  if (files.length === 0) {
    return [];
  }

  const hashes = git({
    directory: root,
    args: ["hash-object", "--stdin-paths"],
    input: files.map(file => join(folder, file)).join("\n")
  });
  const answers = lines(
    git({
      directory: root,
      args: ["cat-file", "--batch-check"],
      input: hashes
    })
  );
  return files.filter((_, iFile) => answers[iFile].endsWith(MISSING_MARK));
}

/** Every orphan folder, with why it stays (null when it can go). A trash folder
 *  was already judged finished, so it always goes. */
export function judgeOrphans({ root, now }) {
  const registered = listWorktrees(root);
  const orphans = agentFolders(root).filter(
    folder =>
      !existsSync(join(folder, ".git")) &&
      !registered.some(({ path }) =>
        isSamePath({
          left: path,
          right: folder
        })
      )
  );
  return orphans.map(path => {
    if (path.includes(TRASH_PREFIX)) {
      return {
        path,
        reason: null
      };
    }

    if (now - statSync(path).mtimeMs < WORKTREE_IDLE_MILLISECONDS) {
      return {
        path,
        reason: "active in the last day"
      };
    }

    const unknown = unknownFiles({
      root,
      folder: path
    });
    return {
      path,
      reason: unknown.length > 0 ? `${unknown.length} file(s) git has never seen, e.g. ${unknown[0]}` : null
    };
  });
}
