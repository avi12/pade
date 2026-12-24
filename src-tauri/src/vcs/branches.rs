//! Branch queries: the current HEAD branch, the local branch list, the branches
//! only a remote has yet, and the switch between them.

use crate::util::off_worker;
use crate::util::off_worker_or_default;
use crate::util::validated::PathText;
use crate::util::validated::{check_text, checked_text};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::util::map_concurrently;
use crate::vcs::{run_git, HEAD_REFERENCE};

/// The current HEAD branch name - the one authoritative "current branch" query,
/// used by `vcs_commit`, the per-project branch chip, and remote resolution.
/// `rev-parse --abbrev-ref HEAD` reports `HEAD` on a detached checkout, which
/// (with an empty result on a non-repo) maps to `None` - no branch.
pub(super) fn current_branch(cwd: &Path) -> Option<String> {
    let raw = run_git(cwd, &["rev-parse", "--abbrev-ref", HEAD_REFERENCE]).ok()?;
    let name = raw.trim();
    let is_invalid_name = name.is_empty() || name == HEAD_REFERENCE;
    if is_invalid_name {
        return None;
    }
    Some(name.to_string())
}

/// Current HEAD branch for each of `paths`, for the switcher's per-project branch
/// chip. Queries git per path, several at once; a path that isn't a git repo or is on a detached
/// HEAD is omitted, so the frontend shows a chip only where one exists.
#[tauri::command]
pub(crate) async fn vcs_branch_of(paths: Vec<PathText>) -> BTreeMap<String, String> {
    let paths: Vec<String> = paths.into_iter().map(String::from).collect();
    off_worker_or_default(move || branches_of(paths)).await
}

fn branches_of(paths: Vec<String>) -> BTreeMap<String, String> {
    let branches = map_concurrently(&paths, |path| current_branch(Path::new(path)));
    paths
        .into_iter()
        .zip(branches)
        .filter_map(|(path, branch)| Some((path, branch?)))
        .collect()
}

/// Every branch name one `git branch` invocation printed, in git's order and
/// without the blank padding lines. The one place the branch list is parsed -
/// [`vcs_branches`] and [`vcs_remote_branches`] differ only in the refs asked for.
fn branch_names(cwd: &Path, arguments: &[&str]) -> Result<Vec<String>, String> {
    let raw = run_git(cwd, arguments)?;
    Ok(raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect())
}

/// The repo's local branches - the one query [`vcs_branches`] answers and
/// [`vcs_remote_branches`] subtracts, so both read the same list.
fn local_branches(cwd: &Path) -> Result<Vec<String>, String> {
    branch_names(cwd, &["branch", "--format=%(refname:short)"])
}

checked_text!(
    /// A branch's name, as git is asked for it.
    BranchName,
    check_text
);

/// Local branches in the current repo (empty/Err when not a git repo).
#[tauri::command]
pub(crate) async fn vcs_branches(cwd: PathText) -> Result<Vec<String>, String> {
    off_worker(move || {
        let cwd: &Path = cwd.as_ref();
        local_branches(cwd)
    })
    .await
}

/// Branches that exist only on a remote - `origin/feature` with no local
/// `feature` - under their short name, so the switcher can offer the work a
/// fresh clone hasn't checked out yet. `git switch <name>` then creates the
/// local tracking branch. `strip=3` drops `refs/remotes/<remote>/`, keeping a
/// slashed branch name (`feat/x`) whole; `HEAD` is the remote's symbolic
/// default pointer, not a branch of its own.
#[tauri::command]
pub(crate) async fn vcs_remote_branches(cwd: PathText) -> Result<Vec<String>, String> {
    off_worker(move || {
        let cwd: &Path = cwd.as_ref();
        let local: BTreeSet<String> = local_branches(cwd)?.into_iter().collect();
        let remote = branch_names(
            cwd,
            &[
                "for-each-ref",
                "--format=%(refname:strip=3)",
                "refs/remotes",
            ],
        )?;

        let mut seen = BTreeSet::new();
        Ok(remote
            .into_iter()
            .filter(|name| {
                name != HEAD_REFERENCE && !local.contains(name) && seen.insert(name.clone())
            })
            .collect())
    })
    .await
}

/// Check `branch` out in the repo at `cwd` and report the branch HEAD ended on.
///
/// `--end-of-options` keeps a branch named like a switch (`-f`) an argument.
/// Git refuses a switch that would lose uncommitted work, or one whose branch is
/// already checked out in another worktree; that refusal surfaces verbatim
/// through `run_git` so the caller can say what stands in the way.
#[tauri::command]
pub(crate) async fn vcs_switch_branch(cwd: PathText, branch: BranchName) -> Result<String, String> {
    off_worker(move || {
        let cwd: &Path = cwd.as_ref();
        let branch = String::from(branch);
        run_git(cwd, &["switch", "--end-of-options", &branch])?;
        current_branch(cwd).ok_or_else(|| format!("switched to {branch} but HEAD is detached"))
    })
    .await
}
