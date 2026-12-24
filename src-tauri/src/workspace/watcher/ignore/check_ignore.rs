//! The batched `git check-ignore` exchange behind the Change Feed's git-mode
//! ignore policy: how each path is spelled to git, and the one child process
//! that answers a whole batch.

use crate::vcs::git_in;
use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

/// One path put to `git check-ignore`, spelled the way git takes it and echoes
/// it back: relative to the work tree, `/`-separated, and a folder with a
/// trailing `/` so folder-only patterns (`build/`) match it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CheckIgnoreQuestion {
    spelling: String,
}

impl CheckIgnoreQuestion {
    const FOLDER_SUFFIX: char = '/';

    pub(super) fn file(root: &Path, path: &Path) -> Option<Self> {
        let relative = path.strip_prefix(root).ok()?.to_str()?;
        Some(Self {
            spelling: relative.replace('\\', "/"),
        })
    }

    pub(super) fn folder(root: &Path, folder: &Path) -> Option<Self> {
        let mut question = Self::file(root, folder)?;
        question.spelling.push(Self::FOLDER_SUFFIX);
        Some(question)
    }

    /// Whether git listed this question among the ignored, however it trimmed
    /// a folder's trailing `/`.
    pub(super) fn is_in(&self, ignored: &HashSet<String>) -> bool {
        ignored.contains(&self.spelling)
            || ignored.contains(self.spelling.trim_end_matches(Self::FOLDER_SUFFIX))
    }
}

/// Shell one `git -C <root> check-ignore -z --stdin` for a whole batch - the
/// paths written to it NUL-separated, as VS Code feeds it - and return the
/// paths git would ignore (exit 0: some are, 1: none are). Because
/// git evaluates each path against every applicable ignore source itself, this
/// honors nested `.gitignore` files, `.git/info/exclude`, `core.excludesFile`,
/// and negations. `None` when git gave no answer - it failed to spawn or exited
/// with an error - so the caller neither trusts nor memoizes it. Scoped to
/// `root` via `-C`, never PADE's process cwd.
///
/// The exchange runs on a thread of its own. This is called from notify's
/// watcher thread, and on Windows a write to a child's stdin waits alertably:
/// notify's own completion routine then runs inside that wait, takes the event
/// handler lock this very thread already holds, and deadlocks it - which froze
/// every terminal once the locks it held starved the async runtime.
pub(super) fn git_ignored_among(
    root: &Path,
    questions: &[CheckIgnoreQuestion],
) -> Option<HashSet<String>> {
    std::thread::scope(|scope| {
        scope
            .spawn(|| ask_git_check_ignore(root, questions))
            .join()
            .ok()
            .flatten()
    })
}

fn ask_git_check_ignore(root: &Path, questions: &[CheckIgnoreQuestion]) -> Option<HashSet<String>> {
    const SOME_IGNORED_EXIT_CODE: i32 = 0;
    const NONE_IGNORED_EXIT_CODE: i32 = 1;
    const PATH_SEPARATOR: char = '\0';
    let mut child = git_in(root)
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut batch = String::new();
    for question in questions {
        batch.push_str(&question.spelling);
        batch.push(PATH_SEPARATOR);
    }
    // Dropping stdin after the write closes it, so git answers and exits.
    let is_written = child
        .stdin
        .take()
        .is_some_and(|mut stdin| stdin.write_all(batch.as_bytes()).is_ok());
    let output = child.wait_with_output().ok()?;
    if !is_written {
        return None;
    }
    match output.status.code() {
        Some(SOME_IGNORED_EXIT_CODE) => Some(
            String::from_utf8_lossy(&output.stdout)
                .split(PATH_SEPARATOR)
                .filter(|path| !path.is_empty())
                .map(str::to_owned)
                .collect(),
        ),
        Some(NONE_IGNORED_EXIT_CODE) => Some(HashSet::new()),
        _ => None,
    }
}
