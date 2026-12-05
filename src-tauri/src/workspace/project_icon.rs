//! A project's own icon - its favicon, extension, app or package icon - which a
//! project row shows over the language logo when one is declared.
//!
//! Resolution only reads files inside the project (`files`), takes pictures
//! whose bytes prove their type (`image`), and never runs project code. Each
//! ecosystem's declarations are read in `sources`; where none declares one,
//! `discovery` looks for a logo the project shows or names as its own.

mod discovery;
mod files;
mod image;
mod markup;
mod resolve;
mod sources;
#[cfg(test)]
mod tests;

use crate::util::map_concurrently;
use crate::util::off_worker_or_default;
use crate::util::validated::PathText;
use crate::workspace::ide::{census_stamp, project_key, CensusStamp};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// The largest size, in device pixels, a row can ask an icon for.
const MAXIMUM_ICON_PIXELS: u32 = 512;

/// The size an icon is shown at, in device pixels.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(try_from = "u32")]
pub(crate) struct IconPixels(u32);

impl TryFrom<u32> for IconPixels {
    type Error = &'static str;

    fn try_from(pixels: u32) -> Result<Self, Self::Error> {
        if (1..=MAXIMUM_ICON_PIXELS).contains(&pixels) {
            Ok(Self(pixels))
        } else {
            Err("icon pixels out of range")
        }
    }
}

/// The step of the fallback chain (`resolve`) that chose an icon.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum IconSource {
    /// The root's own ecosystem declaration.
    Declared,
    /// The main app member's declaration, in a workspace.
    Member,
    /// The logo heading the README.
    Readme,
    /// A tracked file naming itself the logo.
    Named,
}

/// A project's icon, ready to be an `<img>` source.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectIcon {
    source: IconSource,
    /// The chosen file, relative to the project.
    file: String,
    data_url: String,
}

type CacheKey = (String, IconPixels);
type CachedIcon = (CensusStamp, Option<ProjectIcon>);

static ICON_CACHE: LazyLock<Mutex<HashMap<CacheKey, CachedIcon>>> = LazyLock::new(Default::default);

/// The own icon of each of `paths` at `pixels`; a project with none is omitted,
/// so its row keeps the language logo.
// `async` + `spawn_blocking`: manifest and picture reads for a batch of rows.
#[tauri::command]
pub(crate) async fn project_icons(
    paths: Vec<PathText>,
    pixels: IconPixels,
) -> BTreeMap<String, ProjectIcon> {
    off_worker_or_default(move || {
        let paths: Vec<String> = paths.into_iter().map(String::from).collect();
        let icons = map_concurrently(&paths, |path| cached_icon(Path::new(path), pixels));
        paths
            .into_iter()
            .zip(icons)
            .filter_map(|(path, icon)| Some((path, icon?)))
            .collect()
    })
    .await
}

/// Resolved again only when what the language census is stamped by moved: the
/// git index, or a working-tree change a watch reported.
fn cached_icon(project: &Path, pixels: IconPixels) -> Option<ProjectIcon> {
    let key = (project_key(project), pixels);
    let stamp = census_stamp(project);
    let cached = stamp.and_then(|stamp| {
        let cache = ICON_CACHE.lock().ok()?;
        let (resolved_against, icon) = cache.get(&key)?;
        (*resolved_against == stamp).then(|| icon.clone())
    });
    if let Some(icon) = cached {
        return icon;
    }

    let icon = resolve::resolve_icon(project, pixels.0);
    if let (Some(stamp), Ok(mut cache)) = (stamp, ICON_CACHE.lock()) {
        cache.insert(key, (stamp, icon.clone()));
    }
    icon
}
