//! A small `.gitignore` matcher for workspaces git can't answer for.
//!
//! The Change Feed's git-mode ignore policy defers to `git check-ignore`, which
//! is authoritative. But a workspace with no repo yet - a temp workspace the
//! create flow just scaffolded, a folder before its `git init` - can still hold
//! a `.gitignore` describing exactly what its tools will generate, and the feed
//! should honor it there too. This module reads every `.gitignore` from the root
//! down to the path, a deeper file overriding a shallower one, and matches the
//! documented core of the syntax: comments and blanks, `!` negation with
//! last-match-wins, trailing-`/` directory-only patterns, leading-or-inner-`/`
//! anchoring, `*`/`?` within a segment, and `**` across segments. A parent
//! directory that is ignored ignores everything below it - matching git, where
//! a file can't be re-included under an excluded directory.

use crate::workspace::glob::{segment_matches, segments_match};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// The one spelling of the ignore-rules file's name.
pub(crate) const GITIGNORE_FILE_NAME: &str = ".gitignore";

/// One parsed `.gitignore` pattern.
struct Pattern {
    /// The `/`-split glob segments (anchored) or the bare-name glob (floating).
    segments: Vec<String>,
    /// `!`-prefixed: a match re-includes instead of ignoring.
    is_negated: bool,
    /// Trailing `/`: the pattern only matches directories.
    is_directory_only: bool,
    /// Held a `/` (leading or inner): matched against the whole root-relative
    /// path. A bare name floats: it matches its basename at any depth.
    is_anchored: bool,
}

/// The parsed rules of one `.gitignore`. An empty file (or none at all) parses
/// to rules that ignore nothing.
#[derive(Default)]
pub(crate) struct Rules {
    patterns: Vec<Pattern>,
}

/// Every `.gitignore` under one root, each read the first time a path asks
/// about its folder. Edits are picked up by building a new one.
pub(crate) struct NestedRules {
    root: PathBuf,
    /// Keyed by the folder's root-relative, `/`-joined spelling (`""` is the root).
    by_folder: Mutex<HashMap<String, Arc<Rules>>>,
}

impl NestedRules {
    /// Rules for the tree at `root`; nothing is read yet.
    #[must_use]
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            by_folder: Mutex::default(),
        }
    }

    /// Rules whose root file holds `content`, whatever is on disk.
    #[cfg(test)]
    pub(crate) fn with_root_content(root: &Path, content: &str) -> Self {
        Self {
            root: root.to_path_buf(),
            by_folder: Mutex::new(HashMap::from([(
                String::new(),
                Arc::new(Rules::parse(content)),
            )])),
        }
    }

    /// Whether the rules ignore the FILE at the root-relative, `/`-joined
    /// `path`. Walks down from the root: an ignored ancestor ignores the file
    /// outright (git allows no re-include below an excluded directory, so
    /// nothing under it is even read); at each step the deepest `.gitignore`
    /// with a matching pattern decides.
    #[must_use]
    pub(crate) fn is_ignored(&self, path: &str) -> bool {
        let segments: Vec<&str> = path
            .split('/')
            .filter(|segment| !segment.is_empty())
            .collect();
        let mut applicable: Vec<Arc<Rules>> = Vec::new();
        for i_segment in 0..segments.len() {
            applicable.push(self.rules_of(segments.get(..i_segment).unwrap_or_default()));
            let is_directory = i_segment + 1 < segments.len();
            let verdict = applicable
                .iter()
                .enumerate()
                .rev()
                .find_map(|(i_file, rules)| {
                    rules.last_match(segments.get(i_file..=i_segment)?, is_directory)
                });
            let is_ignored_here = verdict == Some(Verdict::Ignored);
            if is_ignored_here {
                return true;
            }
        }
        false
    }

    /// The rules of the `.gitignore` sitting in the folder named by `segments`.
    fn rules_of(&self, segments: &[&str]) -> Arc<Rules> {
        let folder = segments.join("/");
        let read = || {
            let file = self.root.join(&folder).join(GITIGNORE_FILE_NAME);
            Arc::new(std::fs::read_to_string(file).map_or_default(|content| Rules::parse(&content)))
        };
        let known = self
            .by_folder
            .lock()
            .ok()
            .and_then(|by_folder| by_folder.get(&folder).map(Arc::clone));
        if let Some(rules) = known {
            return rules;
        }
        // The file read runs outside the lock, so a slow disk never stalls the
        // other watcher threads asking about their own folders; the first
        // insert wins when two threads race to read the same folder.
        let rules = read();
        let Ok(mut by_folder) = self.by_folder.lock() else {
            return rules;
        };
        Arc::clone(by_folder.entry(folder).or_insert(rules))
    }
}

impl Rules {
    /// Parse `.gitignore` content. Unsupported edges (escapes, trailing-space
    /// significance) are simply treated literally - this backs a change feed,
    /// not git itself.
    #[must_use]
    fn parse(content: &str) -> Self {
        Self {
            patterns: content.lines().filter_map(Pattern::parse).collect(),
        }
    }

    /// The verdict of the last pattern matching `target`, or `None` when no
    /// pattern matches - last-match-wins is gitignore's precedence rule.
    fn last_match(&self, target: &[&str], is_directory: bool) -> Option<Verdict> {
        self.patterns
            .iter()
            .rev()
            .find(|pattern| (is_directory || !pattern.is_directory_only) && pattern.matches(target))
            .map(Pattern::verdict)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Ignored,
    Included,
}

impl Pattern {
    /// One `.gitignore` line, or `None` for a comment, a blank, or a pattern
    /// that is nothing but slashes.
    fn parse(line: &str) -> Option<Self> {
        let line = line.trim();
        let is_ignored_line = line.is_empty() || line.starts_with('#');
        if is_ignored_line {
            return None;
        }
        let (is_negated, body) = line
            .strip_prefix('!')
            .map_or((false, line), |rest| (true, rest));
        let (is_directory_only, body) = body
            .strip_suffix('/')
            .map_or((false, body), |rest| (true, rest));
        let is_anchored = body.contains('/');
        let body = body.strip_prefix('/').unwrap_or(body);
        if body.is_empty() {
            return None;
        }
        Some(Self {
            segments: body.split('/').map(str::to_string).collect(),
            is_negated,
            is_directory_only,
            is_anchored,
        })
    }

    fn verdict(&self) -> Verdict {
        if self.is_negated {
            Verdict::Included
        } else {
            Verdict::Ignored
        }
    }

    fn matches(&self, target: &[&str]) -> bool {
        if self.is_anchored {
            return segments_match(&self.segments, target);
        }
        // A floating pattern matches the basename at any depth.
        target.last().is_some_and(|name| {
            self.segments
                .first()
                .is_some_and(|segment| segment_matches(segment, name))
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::workspace::gitignore::NestedRules;
    use std::path::Path;

    /// Rules from a root file alone: no folder under this root exists on disk.
    fn root_rules(content: &str) -> NestedRules {
        NestedRules::with_root_content(Path::new("no-such-root"), content)
    }

    #[test]
    fn a_nested_file_adds_rules_and_overrides_the_ones_above() {
        let root = std::env::temp_dir().join(format!("pade-nested-rules-{}", std::process::id()));
        std::fs::create_dir_all(root.join("web/cache")).expect("a scratch tree");
        std::fs::write(root.join(".gitignore"), "*.log\n").expect("root rules");
        std::fs::write(root.join("web/.gitignore"), "!keep.log\n/cache/\n").expect("nested rules");
        let rules = NestedRules::new(&root);

        assert!(rules.is_ignored("debug.log"));
        assert!(rules.is_ignored("web/debug.log"));
        assert!(!rules.is_ignored("web/keep.log"));
        assert!(rules.is_ignored("keep.log"));
        // Anchored to the folder of the file that says it, not to the root.
        assert!(rules.is_ignored("web/cache/entry"));
        assert!(!rules.is_ignored("cache/entry"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bare_names_match_at_any_depth() {
        let rules = root_rules("dist\n*.log\n");
        assert!(rules.is_ignored("dist"));
        assert!(rules.is_ignored("packages/app/dist"));
        assert!(rules.is_ignored("deep/nested/debug.log"));
        assert!(!rules.is_ignored("src/main.ts"));
    }

    #[test]
    fn an_ignored_directory_ignores_everything_below_it() {
        let rules = root_rules("build/\n");
        assert!(rules.is_ignored("build/output.js"));
        assert!(rules.is_ignored("tools/build/deep/file.rs"));
        // Directory-only: a FILE named build is not matched.
        assert!(!rules.is_ignored("build"));
    }

    #[test]
    fn a_slash_anchors_to_the_root() {
        let rules = root_rules("/coverage\ndocs/generated\n");
        assert!(rules.is_ignored("coverage"));
        assert!(!rules.is_ignored("packages/app/coverage"));
        assert!(rules.is_ignored("docs/generated/api.md"));
        assert!(!rules.is_ignored("other/docs/generated"));
    }

    #[test]
    fn negation_wins_as_the_last_match() {
        let rules = root_rules("*.env\n!example.env\n");
        assert!(rules.is_ignored("secrets.env"));
        assert!(!rules.is_ignored("example.env"));
        // Order matters: a later ignore beats an earlier re-include.
        let reversed = root_rules("!example.env\n*.env\n");
        assert!(reversed.is_ignored("example.env"));
    }

    #[test]
    fn no_reinclude_below_an_excluded_directory() {
        let rules = root_rules("generated/\n!generated/keep.md\n");
        // Git's own rule: the excluded parent wins over the child re-include.
        assert!(rules.is_ignored("generated/keep.md"));
    }

    #[test]
    fn double_star_spans_directories() {
        let rules = root_rules("**/fixtures/*.snap\napps/**/tmp\n");
        assert!(rules.is_ignored("tests/fixtures/a.snap"));
        assert!(rules.is_ignored("fixtures/b.snap"));
        assert!(rules.is_ignored("apps/web/cache/tmp"));
        assert!(!rules.is_ignored("apps/tmp.txt"));
    }

    #[test]
    fn wildcards_step_over_whole_non_ascii_characters() {
        let rules = root_rules("t?st-*.md\nnotes-*é\n");
        assert!(rules.is_ignored("tést-שלום.md"));
        assert!(rules.is_ignored("docs/notes-café"));
        assert!(!rules.is_ignored("tst-a.md"));
        assert!(!rules.is_ignored("notes-cafe"));
    }

    #[test]
    fn comments_and_blanks_ignore_nothing() {
        let rules = root_rules("# a comment\n\n   \n");
        assert!(!rules.is_ignored("anything.txt"));
    }
}
