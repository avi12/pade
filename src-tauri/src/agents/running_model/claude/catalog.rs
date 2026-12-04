//! The models Claude Code itself lists: its cached `/model` picker catalog read
//! into names, effort levels with their labels and the recommended level.

use serde::Deserialize;

use crate::agents::running_model::claude::{settings_directory, EffortOption, ModelOption};
use crate::util::lenient::{known_items, known_or_none, read_as};

/// The catalog surface Claude Code's own `/model` picker reads.
const CATALOG_SURFACE_SUFFIX: &str = "-cc.json";
/// The badge Claude puts on the level it recommends for a model.
const RECOMMENDED_BADGE: &str = "Recommended";

/// The cached catalog file.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct Catalog {
    #[serde(deserialize_with = "known_or_none")]
    catalog: Option<CatalogBody>,
}

#[derive(Debug, Deserialize)]
struct CatalogBody {
    #[serde(default, deserialize_with = "known_or_none")]
    config: Option<CatalogConfig>,
}

#[derive(Debug, Deserialize)]
struct CatalogConfig {
    #[serde(default, deserialize_with = "known_items")]
    models: Vec<CatalogModel>,
}

/// One model as the catalog describes it.
#[derive(Debug, Deserialize)]
pub(super) struct CatalogModel {
    id: String,
    #[serde(default, deserialize_with = "known_or_none")]
    name: Option<String>,
    #[serde(default, deserialize_with = "known_or_none")]
    thinking: Option<Thinking>,
    #[serde(default, deserialize_with = "known_or_none")]
    runtime: Option<Runtime>,
}

#[derive(Debug, Deserialize)]
struct Thinking {
    #[serde(default, deserialize_with = "known_items")]
    effort_options: Vec<CatalogEffort>,
}

#[derive(Debug, Deserialize)]
struct CatalogEffort {
    #[serde(default, deserialize_with = "known_or_none")]
    id: Option<String>,
    #[serde(default, deserialize_with = "known_or_none")]
    name: Option<String>,
    #[serde(default, deserialize_with = "known_or_none")]
    badge: Option<Badge>,
}

#[derive(Debug, Deserialize)]
struct Badge {
    #[serde(default, deserialize_with = "known_or_none")]
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Runtime {
    #[serde(default, deserialize_with = "known_or_none")]
    default_effort: Option<String>,
}

impl Catalog {
    fn models(&self) -> &[CatalogModel] {
        self.catalog
            .as_ref()
            .and_then(|body| body.config.as_ref())
            .map_or_default(|config| config.models.as_slice())
    }

    /// The level the catalog says `model` starts at.
    pub(super) fn default_effort(&self, model: &str) -> Option<&str> {
        let entry = self.models().iter().find(|entry| entry.id == model)?;
        entry.runtime.as_ref()?.default_effort.as_deref()
    }
}

/// The models Claude Code itself lists, from the catalog it caches under
/// `~/.claude/cache/model-catalog` - names, effort levels with their labels,
/// and the recommended level, exactly as its picker shows them.
pub(in crate::agents::running_model) fn options() -> Vec<ModelOption> {
    let Some(catalog) = newest_catalog() else {
        return Vec::new();
    };
    catalog.models().iter().map(model_option).collect()
}

pub(super) fn model_option(model: &CatalogModel) -> ModelOption {
    let effort_options = model
        .thinking
        .as_ref()
        .map_or_default(|thinking| thinking.effort_options.as_slice());
    let recommended_effort = effort_options
        .iter()
        .find(|option| is_recommended(option))
        .and_then(|option| option.id.clone());
    ModelOption {
        id: model.id.clone(),
        name: model.name.as_ref().unwrap_or(&model.id).clone(),
        efforts: effort_options.iter().filter_map(effort_option).collect(),
        recommended_effort,
    }
}

fn effort_option(option: &CatalogEffort) -> Option<EffortOption> {
    let id = option.id.as_ref()?;
    Some(EffortOption {
        id: id.clone(),
        name: option.name.as_ref().unwrap_or(id).clone(),
    })
}

fn is_recommended(effort_option: &CatalogEffort) -> bool {
    effort_option
        .badge
        .as_ref()
        .and_then(|badge| badge.message.as_deref())
        == Some(RECOMMENDED_BADGE)
}

/// The most recently written catalog for Claude Code's own picker.
pub(super) fn newest_catalog() -> Option<Catalog> {
    let directory = settings_directory()?.join("cache").join("model-catalog");
    let newest = std::fs::read_dir(directory)
        .ok()?
        .flatten()
        .filter(is_picker_catalog)
        .max_by_key(|entry| {
            entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .ok()
        })?;
    read_as(&newest.path())
}

fn is_picker_catalog(entry: &std::fs::DirEntry) -> bool {
    entry
        .file_name()
        .to_string_lossy()
        .ends_with(CATALOG_SURFACE_SUFFIX)
}
