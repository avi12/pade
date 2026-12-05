//! Where each ecosystem declares its icon. A detector answers with groups of
//! candidate files, most authoritative group first; the picture that fits best
//! within the first readable group wins.

mod desktop;
mod dotnet;
mod extension;
mod mobile;
mod packaging;
mod web;

use crate::workspace::project_icon::files::{RelativePath, Unit};
use serde::de::DeserializeOwned;

pub(super) type Candidates = Vec<Vec<RelativePath>>;

/// Most specific first: an extension or app shell also looks like a website.
pub(super) const DETECTORS: &[fn(&Unit<'_>) -> Candidates] = &[
    extension::wxt,
    extension::browser_extension,
    extension::vscode_extension,
    extension::intellij_plugin,
    desktop::tauri,
    desktop::electron,
    desktop::wails,
    mobile::flutter,
    mobile::android,
    mobile::apple,
    dotnet::dotnet,
    web::website,
    packaging::rust,
    packaging::python,
    packaging::windows_resources,
];

/// A unit's JSON file in the shape `T`.
fn json<T: DeserializeOwned>(unit: &Unit<'_>, written: &str) -> Option<T> {
    serde_json::from_str(&unit.text(written)?).ok()
}

/// `name` inside `folder`, where `""` is no folder at all.
fn inside(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_string()
    } else {
        format!("{folder}/{name}")
    }
}

/// The first of `bases` (folders below the unit) where `written` is a file.
fn first_existing(unit: &Unit<'_>, bases: &[&str], written: &str) -> Option<RelativePath> {
    bases.iter().find_map(|base| {
        unit.path(base)?
            .join(written)
            .filter(|path| unit.project.is_file(path))
    })
}
