//! Process-tree work on an agent session's OS process: ending a whole tree (a
//! session's teardown, in the PTY host) and finding the subtree an agent spawned
//! for a known task (the Tasks dock's stop and liveness, in the app). Keyed on
//! the OS process tree and the task command only - nothing agent-specific.

use std::collections::{HashMap, HashSet};

/// Terminate a process and every descendant it spawned. `Child::kill` reaches
/// only the immediate child, so an agent's grandchildren live on and hold the
/// workspace cwd; `taskkill /T` walks the tree from `process_id` and ends them all, `/F`
/// forces it. Best-effort - a process already gone just makes this a no-op.
/// Shelled out through `util::command` so it inherits `CREATE_NO_WINDOW`.
#[cfg(windows)]
pub(crate) fn kill_process_tree(process_id: u32) {
    let _ = crate::util::command("taskkill")
        .args(["/F", "/T", "/PID", &process_id.to_string()])
        .output();
}

/// One running process from a system snapshot: its id, its parent's id, and the
/// command line it was launched with - the minimum needed to walk the tree and
/// recognise the task an agent started.
#[derive(Debug, Clone)]
struct ProcessInfo {
    process_id: u32,
    parent_process_id: u32,
    command_line: String,
}

/// Collapse every run of whitespace to one space, so a command matches regardless
/// of the shell's own reformatting of the line it launched.
fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A shell separator or quote - anything that is not part of a command token.
fn is_command_boundary(character: char) -> bool {
    matches!(
        character,
        ' ' | '"' | '\'' | '&' | '|' | ';' | '(' | ')' | '<' | '>'
    )
}

/// Whether `command_line` runs `command` as a whole token run - bounded on both
/// sides by a shell separator. A bounded substring match, so it fires when the
/// shell wraps the command (`bash -c "pnpm dev"`, a `cd … &&` prefix, a redirect)
/// yet never mistakes `pnpm dev` for a run of `pnpm dev:prod`.
fn command_matches(command_line: &str, command: &str) -> bool {
    let haystack = collapse_whitespace(command_line);
    let needle = collapse_whitespace(command);
    if needle.is_empty() {
        return false;
    }

    haystack
        .match_indices(needle.as_str())
        .any(|(start, matched)| {
            let end = start + matched.len();
            let is_bounded_before = haystack[..start]
                .chars()
                .next_back()
                .is_none_or(is_command_boundary);
            let is_bounded_after = haystack[end..]
                .chars()
                .next()
                .is_none_or(is_command_boundary);
            is_bounded_before && is_bounded_after
        })
}

/// The processes under `root` whose command line runs `command` - the subtree an
/// agent spawned for a known task. Pure over a process snapshot so the tree-walk
/// and match are unit-testable without enumerating the live system. `root` (the
/// agent itself) is never included, so a Stop can never kill the agent.
fn task_processes(processes: &[ProcessInfo], root: u32, command: &str) -> Vec<u32> {
    let descendants = descendants(
        processes
            .iter()
            .map(|process| (process.process_id, process.parent_process_id)),
        root,
    );
    processes
        .iter()
        .filter(|process| descendants.contains(&process.process_id))
        .filter(|process| command_matches(&process.command_line, command))
        .map(|process| process.process_id)
        .collect()
}

/// Every process below `root`, from `(process, parent)` links. `root` itself is
/// never included.
fn descendants(links: impl IntoIterator<Item = (u32, u32)>, root: u32) -> HashSet<u32> {
    // Index children by parent once, so the walk is linear in the snapshot
    // rather than a full rescan per visited process.
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (process_id, parent_process_id) in links {
        let is_own_parent = process_id == parent_process_id;
        if !is_own_parent {
            children
                .entry(parent_process_id)
                .or_default()
                .push(process_id);
        }
    }

    let mut found: HashSet<u32> = HashSet::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for &child in children.get(&parent).into_iter().flatten() {
            if found.insert(child) {
                frontier.push(child);
            }
        }
    }
    found
}

/// Snapshot the processes under `root` (id, parent, command line): one system
/// process list, then the command lines of `root`'s descendants alone - a
/// process that exits in between simply drops out.
#[cfg(windows)]
fn snapshot_processes(root: u32) -> Result<Vec<ProcessInfo>, String> {
    let entries = process_snapshot::processes().map_err(|error| error.to_string())?;
    let below_root = descendants(
        entries
            .iter()
            .map(|entry| (entry.process_id, entry.parent_process_id)),
        root,
    );
    Ok(entries
        .into_iter()
        .filter(|entry| below_root.contains(&entry.process_id))
        .filter_map(|entry| {
            Some(ProcessInfo {
                process_id: entry.process_id,
                parent_process_id: entry.parent_process_id,
                command_line: process_snapshot::command_line(entry.process_id)?,
            })
        })
        .collect())
}

/// Find and kill the subtree(s) an agent spawned for `command`, anywhere under its
/// process `root`. Returns whether anything matched. Windows only - the snapshot
/// and the tree-kill both go through Windows tooling.
#[cfg(windows)]
pub(crate) fn stop_task_tree(root: u32, command: &str) -> Result<bool, String> {
    let processes = snapshot_processes(root)?;
    let targets = task_processes(&processes, root, command);
    for process_id in &targets {
        kill_process_tree(*process_id);
    }

    Ok(!targets.is_empty())
}

#[cfg(not(windows))]
pub(crate) fn stop_task_tree(_root: u32, _command: &str) -> Result<bool, String> {
    Ok(false)
}

/// Whether any process under `root` still runs `command`. Snapshot-and-match with
/// no kill - the read half of [`stop_task_tree`], used to poll an attached task's
/// liveness. Windows only.
#[cfg(windows)]
pub(crate) fn task_running(root: u32, command: &str) -> Result<bool, String> {
    let processes = snapshot_processes(root)?;
    Ok(!task_processes(&processes, root, command).is_empty())
}

/// The ids of `root` and every process below it whose executable is
/// `executable` (`agy.exe`), compared without case as Windows does. Empty when
/// the process table can't be read.
#[cfg(windows)]
pub(crate) fn processes_named(root: u32, executable: &str) -> Vec<u32> {
    let Ok(entries) = process_snapshot::processes() else {
        return Vec::new();
    };
    let mut tree = descendants(
        entries
            .iter()
            .map(|entry| (entry.process_id, entry.parent_process_id)),
        root,
    );
    tree.insert(root);
    entries
        .into_iter()
        .filter(|entry| tree.contains(&entry.process_id))
        .filter(|entry| entry.executable_name.eq_ignore_ascii_case(executable))
        .map(|entry| entry.process_id)
        .collect()
}

#[cfg(not(windows))]
pub(crate) fn processes_named(_root: u32, _executable: &str) -> Vec<u32> {
    Vec::new()
}

/// Whether an executable's file name is a PADE app's (`pade.exe`, a dev or
/// renamed `pade-<something>.exe`), compared without case as Windows does.
fn is_pade_executable(executable_name: &str) -> bool {
    let path = std::path::Path::new(executable_name);
    let is_executable = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"));
    let is_named_pade = path
        .file_stem()
        .is_some_and(|stem| stem.to_string_lossy().to_lowercase().starts_with("pade"));
    is_executable && is_named_pade
}

/// The ids of every running PADE process, `None` when the process table cannot
/// be read (or off Windows) - then nobody can tell a live PADE from a dead one.
#[cfg(windows)]
pub(crate) fn live_pade_process_ids() -> Option<HashSet<u32>> {
    let entries = process_snapshot::processes().ok()?;
    Some(
        entries
            .into_iter()
            .filter(|entry| is_pade_executable(&entry.executable_name))
            .map(|entry| entry.process_id)
            .collect(),
    )
}

#[cfg(not(windows))]
pub(crate) fn live_pade_process_ids() -> Option<HashSet<u32>> {
    None
}

#[cfg(not(windows))]
pub(crate) fn task_running(_root: u32, _command: &str) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use crate::terminal::process_tree::*;
    use crate::test_support::assert_empty;

    const SHELL_PROCESS_ID: u32 = 100;

    fn process(process_id: u32, parent_process_id: u32, command_line: &str) -> ProcessInfo {
        ProcessInfo {
            process_id,
            parent_process_id,
            command_line: command_line.to_string(),
        }
    }

    #[test]
    fn command_matches_survives_shell_wrapping() {
        assert!(command_matches(
            "bash -c \"cd app && pnpm dev\"",
            "pnpm dev"
        ));
        assert!(command_matches("pnpm   dev 2>&1", "pnpm dev"));
        assert!(command_matches(
            "cargo check --all-targets | tail",
            "cargo check --all-targets"
        ));
    }

    #[test]
    fn command_matches_rejects_a_longer_sibling() {
        assert!(!command_matches("pnpm dev:prod", "pnpm dev"));
        assert!(!command_matches("pnpm develop", "pnpm dev"));
        assert!(!command_matches("", "pnpm dev"));
    }

    #[test]
    fn task_processes_finds_the_agent_subtree_only() {
        let processes = vec![
            process(100, 1, "claude"),                 // the agent (root)
            process(200, 100, "bash -c \"pnpm dev\""), // the task shell it spawned
            process(300, 200, "node vite"),            // the dev server (no literal match)
            process(400, 1, "pnpm dev"),               // an UNRELATED sibling outside the agent
        ];
        assert_eq!(task_processes(&processes, 100, "pnpm dev"), vec![200]);
    }

    #[test]
    fn task_processes_walks_every_generation_and_survives_a_self_parented_process() {
        let processes = vec![
            process(0, 0, "pnpm dev"),            // the idle process is its own parent
            process(100, 0, "claude"),            // the agent (root)
            process(200, 100, "bash"),            // a child shell
            process(300, 200, "cmd /c pnpm dev"), // a grandchild running the task
            process(400, 300, "pnpm dev"),        // and its own child
        ];
        assert_eq!(task_processes(&processes, 100, "pnpm dev"), vec![300, 400]);
    }

    #[test]
    fn task_processes_never_returns_the_agent_root() {
        let processes = vec![process(100, 1, "claude pnpm dev")];
        assert_empty(&task_processes(&processes, SHELL_PROCESS_ID, "pnpm dev"));
    }

    #[test]
    fn a_pade_executable_is_known_by_its_name() {
        assert!(is_pade_executable("pade.exe"));
        assert!(is_pade_executable("PADE.EXE"));
        assert!(is_pade_executable("pade-dev.exe"));
        assert!(!is_pade_executable("code.exe"));
        assert!(!is_pade_executable("pade"));
    }

    #[cfg(windows)]
    #[test]
    fn the_live_pade_set_reads_the_process_table() {
        assert!(live_pade_process_ids().is_some());
    }
}
