//! The directory names the Change Feed treats as generated when there is no
//! git to ask: the shared build-output catalog, PADE's tool-state folders, and
//! the per-ecosystem output each manifest file at a project root implies.

use crate::util::BUILD_OUTPUT_DIRECTORIES;
use crate::workspace::watcher::ignore::GIT_DIRECTORY_NAME;
use std::collections::HashSet;
use std::path::Path;

/// Tool-state folders the watcher treats as noise on top of the shared
/// [`BUILD_OUTPUT_DIRECTORIES`] catalog: git's own folder and the `.ade` folder
/// PADE kept its state in before it was renamed.
const TOOL_STATE_DIRECTORIES: &[&str] = &[GIT_DIRECTORY_NAME, ".ade"];

/// Folders that hold dependencies, build output or tool state. Their names only
/// decide anything where there is no git to ask; in a repo they merely say which
/// ignored changes are too noisy to keep (see [`IgnoreRules::drops`]).
pub(super) fn noisy_directories() -> impl Iterator<Item = &'static str> {
    BUILD_OUTPUT_DIRECTORIES
        .iter()
        .chain(TOOL_STATE_DIRECTORIES)
        .copied()
}

/// The build- and dependency-output directories a given manifest file implies
/// should be excluded when there is no git to consult. The single authoritative
/// home for the manifest→ignore-directories mapping; each name is a real
/// per-ecosystem generated directory. Matched by exact file name, or by extension
/// for the .NET project/solution manifests. Returns an empty slice for a file that
/// implies nothing.
pub(in crate::workspace::watcher) fn manifest_ignore_directories(
    file_name: &str,
) -> &'static [&'static str] {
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
pub(in crate::workspace::watcher) fn static_ignore_directories(root: &Path) -> HashSet<String> {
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
