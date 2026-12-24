//! Which paths the Change Feed ignores: static directories, gitignore and git check-ignore.

use crate::util::BUILD_OUTPUT_DIRECTORIES;
use crate::vcs::git_in;
use crate::workspace::gitignore::NestedRules;
use crate::workspace::gitignore::GITIGNORE_FILE_NAME;
use crate::workspace::watcher::registry::ProjectRootPayload;
use crate::workspace::watcher::registry::ProjectWatch;
use std::collections::HashMap;
use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use tauri::AppHandle;
use tauri::Emitter;

/// The git metadata entry a workspace gains when `git init` runs - the one
/// authoritative spelling of the `.git` name.
pub(super) const GIT_DIRECTORY_NAME: &str = ".git";

/// Tool-state folders the watcher treats as noise on top of the shared
/// [`BUILD_OUTPUT_DIRECTORIES`] catalog: git's own folder and the `.ade` folder
/// PADE kept its state in before it was renamed.
const TOOL_STATE_DIRECTORIES: &[&str] = &[GIT_DIRECTORY_NAME, ".ade"];

/// Folders that hold dependencies, build output or tool state. Their names only
/// decide anything where there is no git to ask; in a repo they merely say which
/// ignored changes are too noisy to keep (see [`IgnoreRules::drops`]).
fn noisy_directories() -> impl Iterator<Item = &'static str> {
    BUILD_OUTPUT_DIRECTORIES
        .iter()
        .chain(TOOL_STATE_DIRECTORIES)
        .copied()
}

/// Whether `path` is git's own bookkeeping, never a change of the project's.
pub(super) fn is_git_metadata(path: &Path) -> bool {
    path_component_matches(path, |name| name == GIT_DIRECTORY_NAME)
}

/// Whether any component of `path` names an ignored directory, decided by the
/// `is_ignored_name` predicate. One authoritative component scan shared by the
/// noisy-folder test and static-mode exclusion (against a tech-inferred
/// [`HashSet`]).
pub(super) fn path_component_matches(path: &Path, is_ignored_name: impl Fn(&str) -> bool) -> bool {
    path.components()
        .filter_map(|component| component.as_os_str().to_str())
        .any(is_ignored_name)
}

/// Static-mode exclusion: whether `path` lies under any directory named in `directories`.
pub(super) fn is_under_static_ignore_directory(path: &Path, directories: &HashSet<String>) -> bool {
    path_component_matches(path, |name| directories.contains(name))
}

/// How a watch decides a path is "ignored", fixed once per watch root (when
/// `watch_projects` arms the Change Feed on it) and held in its [`IgnoreRules`].
///
/// A git work tree defers to git itself via `git check-ignore`, which honors
/// nested `.gitignore` files, `.git/info/exclude`, the global `core.excludesFile`,
/// and negation rules - exactly what the user's git already ignores, rather than a
/// brittle hand-rolled parse. A folder that is not a git repo has none of those
/// tools, so it falls back to a set of directory names inferred from the manifest
/// files at the root (see [`manifest_ignore_directories`]) unioned with the
/// [`noisy_directories`] baseline - plus the rules of its own `.gitignore` files,
/// nested ones included (a scaffolded project knows what it will generate before
/// its `git init` runs).
///
/// The policy is NOT fixed for the watch's lifetime: any `.gitignore`
/// change/appearance/deletion, and a mid-session `git init`, recompute it (see
/// [`refresh_ignore_policy`]) and announce [`FEED_IGNORE_EVENT`] so the frontend
/// re-filters what it already shows.
pub(super) enum IgnorePolicy {
    /// The root is a git work tree; ask `git check-ignore` per path (memoized).
    /// The `.gitignore` files' own rules answer when git can't (a transient
    /// failure while an agent works the repo), so an ignored file never slips
    /// into the feed on a git hiccup.
    Git { root: PathBuf, rules: NestedRules },
    /// The root is not a git repo; exclude any path whose component names one of
    /// these tech-inferred directories, or that a `.gitignore` ignores.
    Static {
        root: PathBuf,
        directories: HashSet<String>,
        rules: NestedRules,
    },
}

/// One watch root's [`IgnorePolicy`] plus git's memoized answers under it - the
/// one ignore filter shared by the Change Feed and the language watch, so both
/// skip exactly what the project's own git skips.
#[derive(Default)]
pub(super) struct IgnoreRules {
    /// `None` until a policy is installed. Git mode defers to git's own ignore
    /// rules; static mode carries a tech-inferred set of directory names.
    policy: Mutex<Option<IgnorePolicy>>,
    /// Memoized `git check-ignore` results per absolute path - files and the
    /// folders above them (git mode only) - so a path shells git at most once,
    /// and nothing under a folder known to be ignored shells git at all.
    /// Cleared with every new policy, since editing the rules can flip any
    /// path's state.
    git_ignore_cache: Mutex<HashMap<PathBuf, bool>>,
}

impl IgnoreRules {
    /// Adopt a freshly computed policy and forget every memoized decision.
    pub(super) fn install(&self, policy: IgnorePolicy) {
        if let Ok(mut guard) = self.policy.lock() {
            *guard = Some(policy);
        }
        if let Ok(mut cache) = self.git_ignore_cache.lock() {
            cache.clear();
        }
    }

    pub(super) fn is_installed(&self) -> bool {
        self.policy.lock().is_ok_and(|guard| guard.is_some())
    }

    /// Whether a change to `path` never reaches the feed at all: git's own
    /// metadata, or something in a noisy folder that the project's rules do
    /// ignore. A noisy folder's name alone drops nothing - a tracked `build/`
    /// file is a change like any other.
    pub(super) fn drops(&self, path: &Path) -> bool {
        let is_in_noisy_folder =
            path_component_matches(path, |name| noisy_directories().any(|noisy| noisy == name));
        is_git_metadata(path) || (is_in_noisy_folder && self.excludes(path))
    }

    /// Whether the project has ignore rules for the feed to hide by: a repo
    /// always can (nested files, `info/exclude`, the global list), any other
    /// folder once its root has a `.gitignore`.
    pub(super) fn has_rules(&self) -> bool {
        let Ok(guard) = self.policy.lock() else {
            return false;
        };
        match guard.as_ref() {
            None => false,
            Some(IgnorePolicy::Git { .. }) => true,
            Some(IgnorePolicy::Static { root, .. }) => root.join(GITIGNORE_FILE_NAME).is_file(),
        }
    }

    /// Whether the policy excludes `path`. Git mode asks git (memoized per
    /// path); static mode matches the path's component names against the
    /// tech-inferred ignore set, then the `.gitignore` files. A poisoned lock or
    /// an unset policy resolves to "not excluded"; a git failure falls back to
    /// the `.gitignore` files.
    pub(super) fn excludes(&self, path: &Path) -> bool {
        let git_root = {
            let Ok(guard) = self.policy.lock() else {
                return false;
            };
            match guard.as_ref() {
                None => return false,
                Some(IgnorePolicy::Static {
                    root,
                    directories,
                    rules,
                }) => {
                    return is_under_static_ignore_directory(path, directories)
                        || gitignore_excludes(root, rules, path);
                }
                Some(IgnorePolicy::Git { root, .. }) => root.clone(),
            }
        };
        self.git_excludes(&git_root, path)
    }

    /// Whether git considers `path` ignored under the work tree at `root` - the
    /// way VS Code's git integration asks: one batched `git check-ignore` per
    /// cache miss, never one per file. It asks about the path together with
    /// every folder above it that isn't memoized yet, and memoizes each answer.
    /// Git never looks inside an ignored folder, so once a folder is known to
    /// be ignored, everything under it is answered from memory - a tool
    /// churning hundreds of files there costs one git call, not hundreds.
    /// Only git's real answers are memoized: when git fails (twice), the
    /// `.gitignore` files decide this once and the next change asks git again.
    fn git_excludes(&self, root: &Path, path: &Path) -> bool {
        let unknown_folders = {
            let Ok(cache) = self.git_ignore_cache.lock() else {
                return false;
            };
            // A memoized path is the common case: answer it before building
            // the list of folders above it.
            if let Some(&is_ignored) = cache.get(path) {
                return is_ignored;
            }
            let folders = folders_between(root, path);
            if folders
                .iter()
                .any(|folder| cache.get(folder) == Some(&true))
            {
                return true;
            }
            folders
                .into_iter()
                .filter(|folder| !cache.contains_key(folder))
                .collect::<Vec<_>>()
        };

        // A path gone from disk may have been a folder - a deleted lock or
        // cache folder that only a folder pattern (`.build-lock/`) ignores -
        // so it is asked about as both.
        let is_gone = !path.exists();
        let path_as_folder = is_gone.then(|| CheckIgnoreQuestion::folder(root, path));
        let questions = unknown_folders
            .iter()
            .map(|folder| CheckIgnoreQuestion::folder(root, folder))
            .chain(std::iter::once(CheckIgnoreQuestion::file(root, path)))
            .chain(path_as_folder)
            .collect::<Option<Vec<_>>>();
        let Some(questions) = questions else {
            return self.gitignore_files_exclude(path);
        };
        let answer =
            git_ignored_among(root, &questions).or_else(|| git_ignored_among(root, &questions));
        let Some(ignored) = answer else {
            return self.gitignore_files_exclude(path);
        };

        let is_ignored = questions.iter().any(|question| question.is_in(&ignored));
        if let Ok(mut cache) = self.git_ignore_cache.lock() {
            // A long session churning many distinct files must not grow the
            // memo forever: past the cap it restarts, costing only fresh git
            // questions for what is touched next.
            let is_over_limit = cache.len() >= GIT_IGNORE_CACHE_LIMIT;
            if is_over_limit {
                cache.clear();
            }
            for (folder, question) in unknown_folders.iter().zip(&questions) {
                cache.insert(folder.clone(), question.is_in(&ignored));
            }
            cache.insert(path.to_path_buf(), is_ignored);
        }
        is_ignored
    }

    /// Whether the `.gitignore` files alone ignore `path` - git mode's answer
    /// while git itself can't give one.
    fn gitignore_files_exclude(&self, path: &Path) -> bool {
        let Ok(guard) = self.policy.lock() else {
            return false;
        };
        match guard.as_ref() {
            Some(IgnorePolicy::Git { root, rules }) => gitignore_excludes(root, rules, path),
            _ => false,
        }
    }
}

/// Memoized `git check-ignore` answers kept before the memo restarts.
const GIT_IGNORE_CACHE_LIMIT: usize = 16_384;

/// Announces that the ignore rules themselves changed (a `.gitignore` touched,
/// a `git init` flipping the policy). Carries only the affected project's root
/// ([`ProjectRootPayload`]): the frontend re-asks `feed_ignored` about the
/// events it holds, so the answer is never stale.
pub(super) const FEED_IGNORE_EVENT: &str = "feed://ignore-changed";

/// The build- and dependency-output directories a given manifest file implies
/// should be excluded when there is no git to consult. The single authoritative
/// home for the manifest→ignore-directories mapping; each name is a real
/// per-ecosystem generated directory. Matched by exact file name, or by extension
/// for the .NET project/solution manifests. Returns an empty slice for a file that
/// implies nothing.
pub(super) fn manifest_ignore_directories(file_name: &str) -> &'static [&'static str] {
    const NODE: &[&str] = &[
        "node_modules",
        "dist",
        "build",
        "out",
        "coverage",
        ".next",
        ".nuxt",
        ".svelte-kit",
        ".turbo",
        ".cache",
        ".parcel-cache",
    ];
    const RUST: &[&str] = &["target"];
    const PYTHON: &[&str] = &[
        "__pycache__",
        ".venv",
        "venv",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".tox",
        "build",
        "dist",
        ".eggs",
    ];
    const GO_DIRECTORIES: &[&str] = &["vendor", "bin"];
    const JVM: &[&str] = &["target", "build", ".gradle"];
    const RUBY: &[&str] = &["vendor", ".bundle"];
    const PHP: &[&str] = &["vendor"];
    const DOTNET: &[&str] = &["bin", "obj"];
    const NONE: &[&str] = &[];

    let extension = Path::new(file_name)
        .extension()
        .and_then(|name| name.to_str());
    if matches!(extension, Some("csproj" | "sln" | "fsproj")) {
        return DOTNET;
    }

    match file_name {
        "package.json" | "pnpm-lock.yaml" | "yarn.lock" | "package-lock.json" => NODE,
        "Cargo.toml" => RUST,
        "pyproject.toml" | "requirements.txt" | "setup.py" | "Pipfile" => PYTHON,
        "go.mod" => GO_DIRECTORIES,
        "pom.xml" | "build.gradle" | "build.gradle.kts" => JVM,
        "Gemfile" => RUBY,
        "composer.json" => PHP,
        _ => NONE,
    }
}

/// The set of directory names to exclude in static mode: the [`noisy_directories`]
/// baseline unioned with the ignore directories implied by every manifest file
/// sitting directly in `root`. One cheap one-level directory scan, run once per
/// armed root.
pub(super) fn static_ignore_directories(root: &Path) -> HashSet<String> {
    let mut directories: HashSet<String> = noisy_directories().map(str::to_string).collect();
    let Ok(entries) = std::fs::read_dir(root) else {
        return directories;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        for &directory in manifest_ignore_directories(name) {
            directories.insert(directory.to_string());
        }
    }
    directories
}

pub(super) fn is_gitignore_file(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()) == Some(GITIGNORE_FILE_NAME)
}

/// Determine how to exclude ignored files for the watch `root`: git mode when
/// the root is a git work tree (defer to git's own ignore rules), else static
/// mode with a tech-inferred ignore-directory set plus the `.gitignore` files'
/// rules. Runs git once (and, in static mode, one directory scan); re-run
/// whenever the rules could have changed.
pub(super) fn compute_ignore_policy(root: &Path) -> IgnorePolicy {
    let rules = NestedRules::new(root);
    if is_git_work_tree(root) {
        return IgnorePolicy::Git {
            root: root.to_path_buf(),
            rules,
        };
    }
    IgnorePolicy::Static {
        root: root.to_path_buf(),
        directories: static_ignore_directories(root),
        rules,
    }
}

/// Recompute the ignore policy for the project's watch root and forget every
/// memoized git decision - run when the rules themselves may have changed (a
/// `.gitignore` edited/created/deleted anywhere under the root, or a
/// mid-session `git init` flipping the root from static to git mode). The
/// frontend hears [`FEED_IGNORE_EVENT`] and re-filters the events it already
/// shows for that project against the fresh policy (`feed_ignored`).
pub(super) fn refresh_ignore_policy(app: &AppHandle, watch: &ProjectWatch) {
    watch
        .ignore_rules
        .install(compute_ignore_policy(&watch.root));
    let _ = app.emit_to(
        &watch.label,
        FEED_IGNORE_EVENT,
        ProjectRootPayload {
            root: watch.requested_root.clone(),
        },
    );
}

/// Whether `root` sits inside a git work tree, via `git -C <root> rev-parse
/// --is-inside-work-tree` (which prints `true` in a work tree). A missing git
/// binary, a non-repo folder, or a bare repo all resolve to `false`, routing
/// the watch to the static tech-inference fallback instead. Runs git against
/// `root` (not PADE's process cwd) so it reflects the watched project.
pub(super) fn is_git_work_tree(root: &Path) -> bool {
    let Ok(output) = git_in(root)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
    else {
        return false;
    };
    output.status.success() && String::from_utf8_lossy(&output.stdout).trim() == "true"
}

/// Whether the static policy's `.gitignore` rules ignore `path` - matched on
/// its root-relative, `/`-joined spelling. A path outside the root (or one that
/// isn't valid UTF-8) can't match any rule.
pub(super) fn gitignore_excludes(root: &Path, rules: &NestedRules, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let Some(relative) = relative.to_str() else {
        return false;
    };
    rules.is_ignored(&relative.replace('\\', "/"))
}

/// The folders between the work-tree `root` and `path`, outermost first - not
/// the root itself, nor `path`.
fn folders_between(root: &Path, path: &Path) -> Vec<PathBuf> {
    let Ok(relative) = path.strip_prefix(root) else {
        return Vec::new();
    };
    let mut folders = relative
        .ancestors()
        .skip(1)
        .filter(|folder| !folder.as_os_str().is_empty())
        .map(|folder| root.join(folder))
        .collect::<Vec<_>>();
    folders.reverse();
    folders
}

/// One path put to `git check-ignore`, spelled the way git takes it and echoes
/// it back: relative to the work tree, `/`-separated, and a folder with a
/// trailing `/` so folder-only patterns (`build/`) match it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CheckIgnoreQuestion {
    spelling: String,
}

impl CheckIgnoreQuestion {
    const FOLDER_SUFFIX: char = '/';

    fn file(root: &Path, path: &Path) -> Option<Self> {
        let relative = path.strip_prefix(root).ok()?.to_str()?;
        Some(Self {
            spelling: relative.replace('\\', "/"),
        })
    }

    fn folder(root: &Path, folder: &Path) -> Option<Self> {
        let mut question = Self::file(root, folder)?;
        question.spelling.push(Self::FOLDER_SUFFIX);
        Some(question)
    }

    /// Whether git listed this question among the ignored, however it trimmed
    /// a folder's trailing `/`.
    fn is_in(&self, ignored: &HashSet<String>) -> bool {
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
fn git_ignored_among(root: &Path, questions: &[CheckIgnoreQuestion]) -> Option<HashSet<String>> {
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
