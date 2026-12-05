//! The only way icon resolution touches a project's files: relative paths that
//! cannot leave the project, no link followed, every read and walk capped.

use crate::util::is_noise_directory;
use crate::workspace::ide::git_file_listing;
use std::cell::OnceCell;
use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// The largest manifest or config file read as text.
const MAXIMUM_TEXT_BYTES: u64 = 256 * 1024;
/// How many folders below the root a search reaches.
const MAXIMUM_WALK_DEPTH: usize = 6;
/// How many directory entries one search looks at.
const MAXIMUM_WALK_ENTRIES: usize = 4000;
/// How many entries of one listed folder are looked at.
const MAXIMUM_LISTED_ENTRIES: usize = 500;
/// Folders whose icons belong to something other than the project itself.
const UNREPRESENTATIVE_DIRECTORIES: &[&str] = &[
    "test",
    "tests",
    "__tests__",
    "example",
    "examples",
    "sample",
    "samples",
    "fixtures",
    "doc",
    "docs",
    "demo",
    "demos",
    "screenshot",
    "screenshots",
    "captures",
    "external",
    "third_party",
    "third-party",
];

/// Whether a folder's pictures say nothing about the project: dependencies,
/// build output, hidden folders, tests, examples and documentation.
pub(super) fn is_unrepresentative(name: &str) -> bool {
    is_noise_directory(name) || UNREPRESENTATIVE_DIRECTORIES.contains(&name)
}

/// A `/`-joined path below the project root; `""` is the root itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct RelativePath(String);

impl RelativePath {
    /// `written` (as a manifest spells it) seen from this folder, or `None`
    /// when it is absolute, names a drive, stream or URL, or climbs out of the
    /// project.
    pub(super) fn join(&self, written: &str) -> Option<Self> {
        let written = written.trim().replace('\\', "/");
        let is_foreign = written.is_empty() || written.starts_with('/') || written.contains(':');
        if is_foreign {
            return None;
        }
        let mut parts: Vec<&str> = self.0.split('/').filter(|part| !part.is_empty()).collect();
        for part in written.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop()?;
                }
                _ => parts.push(part),
            }
        }
        Some(Self(parts.join("/")))
    }

    pub(super) fn as_str(&self) -> &str {
        &self.0
    }

    /// The last segment.
    pub(super) fn name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or_default()
    }

    /// The folder holding this path.
    pub(super) fn parent(&self) -> Self {
        let parent = self.0.rsplit_once('/').map_or("", |(parent, _)| parent);
        Self(parent.to_string())
    }

    /// The lowercased extension, `""` when there is none.
    pub(super) fn extension(&self) -> String {
        let extension = self.name().rsplit_once('.');
        extension.map_or_else(String::new, |(_, extension)| extension.to_ascii_lowercase())
    }

    /// How many folders sit between `base` and this path, `None` when it isn't
    /// below `base`.
    pub(super) fn depth_below(&self, base: &Self) -> Option<usize> {
        let below = if base.0.is_empty() {
            self.0.as_str()
        } else {
            self.0.strip_prefix(&base.0)?.strip_prefix('/')?
        };
        Some(below.matches('/').count())
    }
}

/// One project's files.
pub(super) struct Project {
    root: PathBuf,
    index: OnceCell<Vec<RelativePath>>,
}

impl Project {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            index: OnceCell::new(),
        }
    }

    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// The files git tracks, or `None` when the project is not a checkout.
    pub(super) fn tracked_files(&self) -> Option<Vec<RelativePath>> {
        let is_checkout = self.root.join(".git").exists();
        let tracked = is_checkout
            .then(|| git_file_listing(&self.root, &["--cached"]))
            .flatten()?;
        let root = RelativePath::default();
        Some(tracked.iter().filter_map(|path| root.join(path)).collect())
    }

    /// The root folder's own name.
    pub(super) fn name(&self) -> Option<&str> {
        self.root.file_name()?.to_str()
    }

    /// Where `path` is on disk, with what is there - refused when any step is a
    /// symlink or junction, which could lead outside the project.
    fn located(&self, path: &RelativePath) -> Option<(PathBuf, fs::Metadata)> {
        let mut located = self.root.clone();
        let mut metadata = fs::metadata(&located).ok()?;
        for part in path.as_str().split('/').filter(|part| !part.is_empty()) {
            located.push(part);
            metadata = fs::symlink_metadata(&located).ok()?;
            if metadata.file_type().is_symlink() {
                return None;
            }
        }
        Some((located, metadata))
    }

    pub(super) fn is_file(&self, path: &RelativePath) -> bool {
        self.located(path)
            .is_some_and(|(_, metadata)| metadata.is_file())
    }

    /// A file's bytes, `None` when it is missing or larger than `limit`.
    pub(super) fn bytes(&self, path: &RelativePath, limit: u64) -> Option<Vec<u8>> {
        let (located, metadata) = self.located(path)?;
        let is_readable = metadata.is_file() && metadata.len() <= limit;
        if !is_readable {
            return None;
        }
        let mut bytes = Vec::new();
        fs::File::open(located)
            .ok()?
            .take(limit)
            .read_to_end(&mut bytes)
            .ok()?;
        Some(bytes)
    }

    /// A manifest's text, without a byte-order mark.
    pub(super) fn text(&self, path: &RelativePath) -> Option<String> {
        let text = String::from_utf8(self.bytes(path, MAXIMUM_TEXT_BYTES)?).ok()?;
        Some(text.trim_start_matches('\u{feff}').to_string())
    }

    /// What `directory` holds, each entry with its own type (a link's, not its
    /// target's).
    fn listing(&self, directory: &RelativePath) -> Vec<(RelativePath, fs::FileType)> {
        let Some((located, _)) = self.located(directory) else {
            return Vec::new();
        };
        let mut listing: Vec<(RelativePath, fs::FileType)> = fs::read_dir(located)
            .into_iter()
            .flatten()
            .flatten()
            .take(MAXIMUM_LISTED_ENTRIES)
            .filter_map(|entry| {
                let path = directory.join(entry.file_name().to_str()?)?;
                Some((path, entry.file_type().ok()?))
            })
            .collect();
        listing.sort_by(|(left, _), (right, _)| left.as_str().cmp(right.as_str()));
        listing
    }

    /// The entries directly inside `directory`, sorted.
    pub(super) fn entries(&self, directory: &RelativePath) -> Vec<RelativePath> {
        let listing = self.listing(directory).into_iter();
        listing.map(|(path, _)| path).collect()
    }

    /// Every file a bounded, shallowest-first walk reaches, walked once.
    pub(super) fn files(&self) -> &[RelativePath] {
        self.index.get_or_init(|| self.walk())
    }

    fn walk(&self) -> Vec<RelativePath> {
        let mut files = Vec::new();
        let mut pending = VecDeque::from([(RelativePath::default(), 0)]);
        let mut remaining = MAXIMUM_WALK_ENTRIES;
        while let Some((directory, depth)) = pending.pop_front() {
            let is_budget_spent = remaining == 0;
            if is_budget_spent {
                break;
            }
            for (entry, kind) in self.listing(&directory).into_iter().take(remaining) {
                remaining -= 1;
                if kind.is_file() {
                    files.push(entry);
                    continue;
                }
                let is_skipped = is_unrepresentative(entry.name());
                let is_entered = kind.is_dir() && !is_skipped && depth < MAXIMUM_WALK_DEPTH;
                if is_entered {
                    pending.push_back((entry, depth + 1));
                }
            }
        }
        files
    }
}

/// One folder of a project that may declare an icon: the root, or a member.
pub(super) struct Unit<'project> {
    pub(super) project: &'project Project,
    pub(super) directory: RelativePath,
}

impl Unit<'_> {
    /// `written` seen from this unit; `""` is the unit's own folder.
    pub(super) fn path(&self, written: &str) -> Option<RelativePath> {
        if written.is_empty() {
            return Some(self.directory.clone());
        }
        self.directory.join(written)
    }

    /// The path `written` names from this unit, when a file is there.
    pub(super) fn file(&self, written: &str) -> Option<RelativePath> {
        self.path(written).filter(|path| self.project.is_file(path))
    }

    pub(super) fn text(&self, written: &str) -> Option<String> {
        self.project.text(&self.path(written)?)
    }

    /// Files at most `depth` folders below this unit that `is_wanted` accepts.
    pub(super) fn find(
        &self,
        depth: usize,
        is_wanted: impl Fn(&RelativePath) -> bool,
    ) -> Vec<RelativePath> {
        self.project
            .files()
            .iter()
            .filter(|path| {
                path.depth_below(&self.directory)
                    .is_some_and(|below| below <= depth)
                    && is_wanted(path)
            })
            .cloned()
            .collect()
    }
}
