//! Tracked pictures that say they are the project's logo, by their own name or
//! their folder's. A folder of many different icons is an icon set, not a logo.

use crate::workspace::project_icon::discovery::words::{is_claim, names_only, variant_base, words};
use crate::workspace::project_icon::files::{is_unrepresentative, Project, RelativePath};
use crate::workspace::project_icon::image::{is_logo_shaped, ICON_EXTENSIONS};
use crate::workspace::project_icon::sources::Candidates;
use std::collections::{BTreeMap, BTreeSet};

/// Folders whose every picture is a logo, whatever it is called.
const LOGO_FOLDERS: &[&str] = &["logo", "logos", "brand", "branding"];
/// Folders of icons, where only a generically or project-named one is the logo.
const ICON_FOLDERS: &[&str] = &["icon", "icons", "favicon", "favicons"];
/// Folders a project conventionally keeps its own artwork under.
const CONVENTIONAL_FOLDERS: &[&str] = &[
    "assets",
    "public",
    "static",
    "src",
    "resources",
    "images",
    "img",
    "media",
    "app",
    "web",
    "ui",
    "ide",
    "frontend",
];
/// More differently named pictures than this make a folder an icon set.
const MAXIMUM_DISTINCT_PICTURES: usize = 4;
/// How many ranked pictures are tried.
const MAXIMUM_GROUPS: usize = 12;
const VECTOR_EXTENSION: &str = "svg";

fn stem(path: &RelativePath) -> &str {
    path.name()
        .rsplit_once('.')
        .map_or(path.name(), |(stem, _)| stem)
}

fn folders(path: &RelativePath) -> Vec<String> {
    let mut folders: Vec<String> = path.as_str().split('/').map(str::to_lowercase).collect();
    folders.pop();
    folders
}

fn is_one_of(folder: Option<&str>, names: &[&str]) -> bool {
    folder.is_some_and(|folder| names.contains(&folder))
}

fn is_artwork_folder(folder: &str) -> bool {
    LOGO_FOLDERS.contains(&folder) || ICON_FOLDERS.contains(&folder)
}

/// A picture that says it is a logo or an icon.
fn is_claiming(path: &RelativePath) -> bool {
    let folder = folders(path).pop();
    is_one_of(folder.as_deref(), LOGO_FOLDERS)
        || is_one_of(folder.as_deref(), ICON_FOLDERS)
        || words(stem(path)).iter().any(|word| is_claim(word))
}

/// Every icon or logo folder above a picture.
fn artwork_folders(path: &RelativePath) -> Vec<String> {
    let mut above = Vec::new();
    let mut found = Vec::new();
    for folder in folders(path) {
        let is_artwork = is_artwork_folder(&folder);
        above.push(folder);
        if is_artwork {
            found.push(above.join("/"));
        }
    }
    found
}

/// The folders a picture counts towards when telling icon sets apart: every
/// icon or logo folder above it, and its own folder when it claims to be a logo.
fn counted_folders(path: &RelativePath) -> BTreeSet<String> {
    let mut counted: BTreeSet<String> = artwork_folders(path).into_iter().collect();
    if is_claiming(path) {
        counted.insert(folders(path).join("/"));
    }
    counted
}

fn icon_sets(pictures: &[RelativePath]) -> BTreeSet<String> {
    let mut named: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for picture in pictures {
        let base = variant_base(stem(picture));
        for folder in counted_folders(picture) {
            named.entry(folder).or_default().insert(base.clone());
        }
    }
    named
        .into_iter()
        .filter(|(_, bases)| bases.len() > MAXIMUM_DISTINCT_PICTURES)
        .map(|(folder, _)| folder)
        .collect()
}

/// Whether the name is the project's to claim: anything in a logo folder, else
/// only generic words and the project's own.
fn is_own(path: &RelativePath, project: &[String]) -> bool {
    is_one_of(folders(path).last().map(String::as_str), LOGO_FOLDERS)
        || names_only(&words(stem(path)), project)
}

/// How many of the folders above a picture are no place projects keep artwork.
fn unconventional_folders(path: &RelativePath) -> usize {
    folders(path)
        .iter()
        .filter(|folder| {
            !CONVENTIONAL_FOLDERS.contains(&folder.as_str()) && !is_artwork_folder(folder)
        })
        .count()
}

/// Smaller is more likely the project's logo: conventionally placed, shallow,
/// then vector.
fn rank(path: &RelativePath) -> (usize, usize, bool) {
    (
        unconventional_folders(path),
        folders(path).len(),
        path.extension() != VECTOR_EXTENSION,
    )
}

pub(in crate::workspace::project_icon) fn named_logos(project: &Project) -> Candidates {
    let tracked = project.tracked_files();
    // A folder that is no checkout says nothing about what is its own, so only
    // its conventional places are believed.
    let is_checkout = tracked.is_some();
    let pictures: Vec<RelativePath> = tracked
        .unwrap_or_else(|| project.files().to_vec())
        .into_iter()
        .filter(|path| {
            ICON_EXTENSIONS.contains(&path.extension().as_str())
                && !folders(path)
                    .iter()
                    .any(|folder| is_unrepresentative(folder))
        })
        .collect();
    let sets = icon_sets(&pictures);
    let own = words(project.name().unwrap_or_default());
    let mut logos: Vec<&RelativePath> = pictures
        .iter()
        .filter(|path| {
            let is_in_set = counted_folders(path)
                .iter()
                .any(|folder| sets.contains(folder));
            let is_believed = is_checkout || unconventional_folders(path) == 0;
            is_believed && is_claiming(path) && !is_in_set && is_own(path, &own)
        })
        .collect();
    logos.sort_by_key(|path| (rank(path), path.as_str().to_string()));

    // One group per picture: its size and theme variants beside it compete on fit.
    let mut grouped = BTreeSet::new();
    logos
        .iter()
        .filter(|path| {
            grouped.insert((path.parent().as_str().to_string(), variant_base(stem(path))))
        })
        .take(MAXIMUM_GROUPS)
        .map(|first| {
            logos
                .iter()
                .filter(|path| {
                    path.parent() == first.parent()
                        && variant_base(stem(path)) == variant_base(stem(first))
                        && is_logo_shaped(project, path)
                })
                .map(|path| (*path).clone())
                .collect()
        })
        .collect()
}
