// The one frontend home for "what is this workspace made of?" (DRY/SSOT).
//
// The backend finds the parts (src-tauri/members.rs: a package by its manifest,
// a checkout by its own `.git`); this store owns the single fetch per project,
// the branch each checkout is on, and which member the workspace is currently
// pointed at. Every surface that shows or acts on a member reads it from here -
// the top bar's switcher and branch pill, the Change Feed's grouping and its
// per-group branch, and the working directory a new agent or an editor opens in
// - so a workspace can never be two different shapes in two places at once.
//
// The pure half (where a member lives, what to call it) is `lib/workspace/members/workspace-members`.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { frontProject } from "@/lib/stores/workspace/active-project/frontProject.svelte";
import type { WorkspaceMember } from "@/lib/types/workspace";
import { latestOnly, latestOnlyByKey } from "@/lib/util/async/latest-only";
import { settledValue } from "@/lib/util/async/settled";
import { memberPath } from "@/lib/workspace/members/workspace-members";

// The project the members below were loaded for. Not a copy of the front
// project: it changes only as a load starts, so `activeMemberIn` can refuse to
// answer for a project whose census has not begun yet.
let root = $state("");
let list = $state<WorkspaceMember[]>([]);
/** HEAD branch per member, keyed by the member's absolute path. Only checkouts
 *  appear: `vcs_branch_of` omits a path that isn't a repo or is detached. */
let branchByPath = $state<Partial<Record<string, string>>>({});
/** The member every "where does this start?" decision points at - always a real
 *  member path, defaulting to the workspace root. */
let active = $state("");

/** The newest census wins: one for a project left (or re-entered) since drops. */
const settleMembers = latestOnly();
/** The newest branch read per workspace wins, so an older read that resolves
 *  late never overwrites a branch switch already shown. */
const settleBranches = latestOnlyByKey<string>();

/** The workspace's members, root first. Empty until a project is loaded. */
export function workspaceMembers() {
  return list;
}

/** Where a member lives on disk. */
export function pathOfMember(member: WorkspaceMember) {
  return memberPath({
    root,
    member
  });
}

/** The branch a member is on, or undefined when it isn't a checkout (or is on a
 *  detached HEAD). */
export function branchOfMember(path: string) {
  return branchByPath[path];
}

/** The member the workspace is pointed at - the directory a new agent tab, a
 *  worktree launch or the editor opens in - answered against the project the
 *  caller means.
 *
 *  The guard is the whole point: opening a project launches its first agent
 *  immediately, well before the census comes back, and a store still holding the
 *  workspace just left must not answer for this one. Unguarded it returned a
 *  stale member - or, on the first project of a session, the empty string, which
 *  spawns the agent in the user's home directory instead of the project. */
export function activeMemberIn(projectRoot: string) {
  const isInProject = root === projectRoot && active.length > 0;
  return isInProject ? active : projectRoot;
}

/** Point the workspace at one of its members. */
export function selectMember(path: string) {
  active = path;
}

/** Load the members of `projectRoot`, then their branches. A project switch
 *  resets the selection to the root: the member you had chosen belongs to the
 *  workspace you just left. The store does this itself whenever the window's
 *  front project changes. */
export async function loadWorkspaceMembers(projectRoot: string) {
  root = projectRoot;
  active = projectRoot;
  list = [];
  branchByPath = {};

  if (!projectRoot) {
    return;
  }

  const answer = await settleMembers({
    promise: settledValue({
      promise: sendMessage(Command.MEMBERS_LIST, { root: projectRoot }),
      fallback: []
    }),
    isCurrent: () => root === projectRoot
  });
  if (!answer.isFresh) {
    return;
  }

  list = answer.value;
  await refreshMemberBranches();
}

/** Re-read every checkout's HEAD - on load, and again whenever git state moves
 *  (a branch switch, a `git init`, a fresh clone inside the workspace). */
export async function refreshMemberBranches() {
  const asked = root;
  const paths = list.filter(member => member.repository).map(member => pathOfMember(member));
  if (paths.length === 0) {
    branchByPath = {};
    return;
  }

  const answer = await settleBranches({
    key: asked,
    promise: settledValue({
      promise: sendMessage(Command.VCS_BRANCH_OF, { paths }),
      fallback: {}
    }),
    isCurrent: () => root === asked
  });
  if (answer.isFresh) {
    branchByPath = answer.value;
  }
}

// Follow the window's front project: each one that comes to the front has its
// members counted afresh. The load runs in a microtask, untracked: it reads and
// writes this store's own state, which the effect must not depend on.
$effect.root(() => {
  $effect(() => {
    const projectRoot = frontProject();
    queueMicrotask(async () => await loadWorkspaceMembers(projectRoot));
  });
});
