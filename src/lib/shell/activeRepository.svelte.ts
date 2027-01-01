// The repository the top bar points at - the workspace root, or the nested
// checkout the member switcher selected - and what its branch pill shows: the
// local branches (which also enable per-branch agents), the branches only the
// remote has so far, the checked-out branch and whether a remote exists. A
// workspace with one member reads exactly as a plain project.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { activeMemberIn } from "@/lib/stores/workspace/active-project/workspaceMembers.svelte";
import { latestOnly } from "@/lib/util/async/latest-only";
import { settledValue } from "@/lib/util/async/settled";
import { remoteUrls } from "@/panels/vcs/remoteUrls.svelte";

export function createActiveRepository({
  project
}: {
  /** The window's open project; empty while none is. */
  project: () => string;
}) {
  // Local branches when the project is a git repo - enables per-branch agents.
  let branches = $state<string[]>([]);
  // Branches only the remote has so far - offered by the branch switcher, which
  // lets git create the local tracking branch on the way in.
  let remoteBranches = $state<string[]>([]);
  // The checked-out branch - the branch pill (empty when the project isn't a git
  // repo or HEAD is detached).
  let currentBranch = $state("");
  // Whether the repo has a remote, read through the side panels' one home for
  // each project's remote URL - a local-only repo has nothing to open in a
  // browser, so the pill's Ctrl-click-opens-on-remote affordance is suppressed.
  let hasRemote = $state(false);

  // Each load supersedes the ones before it, and a clear supersedes them all:
  // an older read answering late never shows another repository's branches.
  const settleLoad = latestOnly();
  let clearCount = 0;

  function clear() {
    clearCount += 1;
    branches = [];
    remoteBranches = [];
    currentBranch = "";
    hasRemote = false;
  }

  async function load() {
    const member = activeMemberIn(project());
    if (!member) {
      clear();
      return;
    }

    // Not a git repository (or git missing) reads as no branches and no remote.
    const reads = Promise.all([
      settledValue({
        promise: sendMessage(Command.VCS_BRANCHES, { cwd: member }),
        fallback: []
      }),
      settledValue({
        promise: sendMessage(Command.VCS_REMOTE_BRANCHES, { cwd: member }),
        fallback: []
      }),
      settledValue<Record<string, string>>({
        promise: sendMessage(Command.VCS_BRANCH_OF, { paths: [member] }),
        fallback: {}
      }),
      remoteUrls.load(member)
    ]);
    const clearsAtStart = clearCount;
    const answer = await settleLoad({
      promise: reads,
      isCurrent: () => clearCount === clearsAtStart && member === activeMemberIn(project())
    });
    if (!answer.isFresh) {
      return;
    }

    const [next, onlyRemote, heads, remote] = answer.value;
    branches = next;
    remoteBranches = onlyRemote;
    currentBranch = heads[member] ?? "";
    hasRemote = remote !== null;
  }

  return {
    get branches() {
      return branches;
    },
    get remoteBranches() {
      return remoteBranches;
    },
    get currentBranch() {
      return currentBranch;
    },
    get hasRemote() {
      return hasRemote;
    },
    /** Re-read the branches of the repository the top bar points at. */
    load,
    /** Forget the branches - the window no longer holds a project. */
    clear
  };
}
