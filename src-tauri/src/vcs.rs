//! Version-control review - Git backend.
//!
//! MVP shells out to the `git` binary the user already has (robust, no native
//! build deps). This module is the single seam behind which other backends
//! (Jujutsu, Mercurial, or a native `gix`/`git2` impl) can slot in later.
//!
//! One concern per submodule; this file holds only the shared plumbing (the
//! `git` runner, the wire separators, the status-kind vocabulary).
//! `tracked` answers the watcher's questions about what a project tracks.

pub(crate) mod branches;
pub(crate) mod clone;
pub(crate) mod inspect;
pub(crate) mod log;
pub(crate) mod pull;
pub(crate) mod remote;
pub(crate) mod restore;
pub(crate) mod status;
mod tracked;
pub(crate) mod worktree;

pub(crate) use tracked::{head_file_text, tracked_set_indexes};

use serde::Serialize;

const NUMSTAT_COLUMNS: usize = 3;

/// ASCII unit separator: splits the fields inside one `--format` record.
const FIELD_SEPARATOR: char = '\u{1f}';
/// ASCII record separator: marks the start of a log entry, so a header line
/// reads apart from the `--numstat` rows that follow it.
const RECORD_SEPARATOR: char = '\u{1e}';

/// The remote a fresh clone names, and the fallback when a branch has none.
const DEFAULT_REMOTE_NAME: &str = "origin";

/// The symbolic ref git prints in place of a branch name on a detached
/// checkout, and the name of a remote's default-branch pointer.
const HEAD_REFERENCE: &str = "HEAD";

/// The `--format` placeholders for the header every commit listing shows -
/// full id, short id, subject, author, relative date - in [`CommitHeader`]'s
/// field order. A listing appends its own extra fields after these.
fn commit_header_format() -> String {
    ["%H", "%h", "%s", "%an", "%cr"].join(&FIELD_SEPARATOR.to_string())
}

/// The header fields shared by the Log view, commit inspection and restore
/// candidates. Flattened into each wire type, so their JSON stays flat.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitHeader {
    id: String,
    short: String,
    summary: String,
    author: String,
    when: String,
}

impl CommitHeader {
    /// Split a record printed with [`commit_header_format`] into the header
    /// and whatever extra fields the listing appended after it.
    fn split_off<'fields, 'text>(
        fields: &'fields [&'text str],
    ) -> Option<(Self, &'fields [&'text str])> {
        let ([id, short, summary, author, when], rest) = fields.split_first_chunk()?;
        let header = Self {
            id: (*id).into(),
            short: (*short).into(),
            summary: (*summary).into(),
            author: (*author).into(),
            when: (*when).into(),
        };
        Some((header, rest))
    }
}

/// One `git --numstat` row: `<additions>\t<deletions>\t<path>`. Binary files
/// print `-` for both counts, which read as zero lines. The path column is
/// empty for a `-z` rename, whose paths follow as their own fields.
struct NumstatRow<'row> {
    additions: u32,
    deletions: u32,
    is_binary: bool,
    path: &'row str,
}

impl<'row> NumstatRow<'row> {
    /// `None` for a line that isn't a numstat row (e.g. a blank separator).
    fn parse(row: &'row str) -> Option<Self> {
        let mut columns = row.splitn(NUMSTAT_COLUMNS, '\t');
        let additions = columns.next()?;
        let deletions = columns.next()?;
        let path = columns.next()?;
        Some(Self {
            additions: additions.parse().unwrap_or(0),
            deletions: deletions.parse().unwrap_or(0),
            is_binary: additions == "-" || deletions == "-",
            path,
        })
    }
}

/// Disable every interactive credential path so a git command that reaches the
/// network fails fast with a real error instead of hanging on an invisible
/// terminal prompt or a credential-manager popup. The one authoritative home for
/// this env pair - shared by [`run_git`] and the clone/probe sites.
fn harden_git(command: &mut std::process::Command) -> &mut std::process::Command {
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
}

/// A bare `git -C <directory>` command, for callers outside `vcs` that read
/// raw output or exit status rather than [`run_git`]'s string result. `-C`
/// scopes it to that directory, never PADE's process cwd.
pub(crate) fn git_in(directory: &std::path::Path) -> std::process::Command {
    let mut command = crate::util::command("git");
    command.arg("-C").arg(directory);
    command
}

/// Run Git inside one explicitly selected workspace. A Tauri process can host
/// several windows at once, so the process working directory belongs to no one
/// window and must never decide which repository a request reads or mutates.
fn run_git(cwd: &str, arguments: &[&str]) -> Result<String, String> {
    run_git_bytes(cwd, arguments).map(into_text)
}

/// Git's stdout as text, taking the buffer over when it is valid UTF-8 (the
/// usual case) instead of copying it.
fn into_text(stdout: Vec<u8>) -> String {
    String::from_utf8(stdout)
        .unwrap_or_else(|invalid| String::from_utf8_lossy(invalid.as_bytes()).into_owned())
}

/// The hardened `git <arguments>` [`run_git`] and its siblings spawn in `cwd`.
fn git_command(cwd: &str, arguments: &[&str]) -> std::process::Command {
    let mut command = crate::util::command("git");
    command.args(arguments).current_dir(cwd);
    harden_git(&mut command);
    command
}

/// [`run_git`] for output that is not text - a committed image's raw bytes.
fn run_git_bytes(cwd: &str, arguments: &[&str]) -> Result<Vec<u8>, String> {
    let output = git_command(cwd, arguments)
        .output()
        .map_err(|error| format!("failed to run git: {error}"))?;

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(output.stdout)
}

/// [`run_git`] with its stdout streamed straight into `file`, for output too
/// large to hold in memory - a committed video handed on to ffmpeg. Whether git
/// succeeded.
fn run_git_into(cwd: &str, arguments: &[&str], file: std::fs::File) -> bool {
    git_command(cwd, arguments)
        .stdout(file)
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// How a working-tree path changed. Serializes to the exact lowercase wire
/// strings the frontend reads - the one authoritative home for those literals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum StatusKind {
    Created,
    Modified,
    Deleted,
    Renamed,
    Untracked,
}

impl StatusKind {
    /// The change kind for a git status letter (`A`/`D`/`R`/`C`), defaulting to
    /// `Modified`. Renames and copies carry a trailing similarity score (`R100`),
    /// so callers pass the leading letter. One authoritative home for the
    /// letter→kind mapping - shared by working-tree status and commit inspection.
    fn from_git_letter(letter: char) -> Self {
        match letter {
            'A' => Self::Created,
            'D' => Self::Deleted,
            'R' | 'C' => Self::Renamed,
            _ => Self::Modified,
        }
    }

    /// The change kind for a whole `--name-status` code such as `R100`.
    fn from_status_code(code: &str) -> Self {
        Self::from_git_letter(code.chars().next().unwrap_or(' '))
    }
}

#[cfg(test)]
mod tests {
    use crate::vcs::{into_text, NumstatRow, StatusKind};

    #[test]
    fn git_text_keeps_valid_utf8_and_replaces_invalid_bytes() {
        assert_eq!(into_text("café".as_bytes().to_vec()), "café");
        assert_eq!(into_text(vec![b'a', 0xFF, b'b']), "a\u{FFFD}b");
    }

    #[test]
    fn parses_a_plain_numstat_row() {
        let row = NumstatRow::parse("3\t2\tsrc/app.ts").expect("numstat row");
        assert_eq!(
            (row.additions, row.deletions, row.path),
            (3, 2, "src/app.ts")
        );
        assert!(!row.is_binary);
    }

    #[test]
    fn counts_a_binary_row_as_zero_lines() {
        let row = NumstatRow::parse("-\t-\tassets/logo.png").expect("numstat row");
        assert_eq!((row.additions, row.deletions), (0, 0));
        assert!(row.is_binary);
    }

    #[test]
    fn rejects_a_line_without_a_path_column() {
        assert!(NumstatRow::parse("3\t2").is_none());
        assert!(NumstatRow::parse("").is_none());
    }

    #[test]
    fn status_kinds_serialize_to_the_lowercase_wire_strings() {
        let kinds = [
            StatusKind::Created,
            StatusKind::Modified,
            StatusKind::Deleted,
            StatusKind::Renamed,
            StatusKind::Untracked,
        ];
        assert_eq!(
            serde_json::to_string(&kinds).expect("serialize kinds"),
            r#"["created","modified","deleted","renamed","untracked"]"#
        );
    }
}
