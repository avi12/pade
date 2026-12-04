//! `OpenCode` adapter: a small JavaScript plugin, loaded for PADE's launches
//! only, writes the session's model straight into PADE's state file.
//!
//! The flow: PADE writes the plugin to its data folder, then sets
//! `OPENCODE_CONFIG_CONTENT` so this launch alone adds it to the user's plugin
//! list - their config is never touched - and `PADE_MODEL_STATE_FILE` so the
//! plugin knows where to write. The plugin records the model and reasoning
//! variant on `chat.message` (every prompt) and `session.updated`. It also
//! reads usage pacing's control (`pacing_control`) from
//! `PADE_PACING_CONTROL_FILE` when it is needed: it moves a subagent's first
//! message onto the paced cap, and on `tool.execute.before` refuses every tool
//! while pacing stops the session and the `task` spawn while it blocks new
//! subagents.
//!
//! A model picked in the TUI stays inside the TUI until the next prompt is
//! sent, so that is when the tab follows; before the first prompt the
//! configured model stands in. Measured against `OpenCode` 1.18.33.

use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::agents::running_model::{
    pacing_control, read_session_state, state_file, EffortOption, ModelOption, RunningModel,
};
use crate::util::lenient::{known_items, known_or_none, read_as, Lenient};

const CONFIG_CONTENT_VARIABLE: &str = "OPENCODE_CONFIG_CONTENT";
const STATE_FILE_VARIABLE: &str = "PADE_MODEL_STATE_FILE";
const CONTROL_FILE_VARIABLE: &str = "PADE_PACING_CONTROL_FILE";
const PLUGIN_FILE: &str = "pade-model.js";
const CONFIG_FILE: &str = "opencode.json";
/// The reasoning-option kind whose values are effort levels.
const EFFORT_OPTION_KIND: &str = "effort";

/// Records the session's model and variant in PADE's state-file shape.
/// `default` is the "no variant chosen" value.
const PLUGIN_SOURCE: &str = r#"// PADE: records this session's model and reasoning variant for its tab, keeps
// its subagents within the model usage pacing caps it at, and refuses tools
// while pacing stops the session or blocks new subagents.
import { readFileSync, writeFileSync } from "node:fs";

const SPAWN_TOOL = "task";
const STOP_REASON = "PADE usage pacing: the usage limit is close, so this session is stopping now. End your turn with a short note of where you left off.";
const SPAWN_REASON = "PADE usage pacing: this account is spending faster than its usage budget allows, so no new subagents can start. The usage limit is not close and nothing is waiting on it: keep going with this work yourself, in this session, without subagents. Do not stop to wait for usage to free up.";

export const PadeModel = async () => {
  const file = process.env.PADE_MODEL_STATE_FILE;
  const controlFile = process.env.PADE_PACING_CONTROL_FILE;
  const subagentSessions = new Set();
  let current = null;
  // No file means the session isn't paced: everything runs as asked.
  const readControl = () => {
    if (!controlFile) return null;
    try {
      return JSON.parse(readFileSync(controlFile, "utf8"));
    } catch {
      return null;
    }
  };
  const capSubagent = (input, output) => {
    const cap = readControl()?.cap;
    const asked = output.message?.model ?? input.model;
    if (!cap || !output.message || !asked) return;
    if (cap.allowed.includes(`${asked.providerID}/${asked.modelID}`)) return;
    const [providerID, ...model] = cap.model.split("/");
    output.message.model = { providerID, modelID: model.join("/") };
  };
  const record = (providerID, modelID, variant) => {
    if (!file || !modelID) return;
    const now = Date.now();
    const effort = variant && variant !== "default" ? variant : null;
    const model = providerID ? `${providerID}/${modelID}` : modelID;
    try {
      writeFileSync(file, JSON.stringify({ model, modelAt: now, effort, effortAt: now, agentSession: current }));
    } catch (error) {
      console.error("pade: could not record the model", error);
    }
  };
  return {
    "tool.execute.before": async (input) => {
      const control = readControl();
      if (!control) return;
      if (control.isStopped) throw new Error(STOP_REASON);
      if (input.tool === SPAWN_TOOL && control.throttle?.isBlockingSpawns) throw new Error(SPAWN_REASON);
    },
    "chat.message": async (input, output) => {
      if (subagentSessions.has(input.sessionID)) {
        capSubagent(input, output);
        return;
      }
      current = input.sessionID;
      record(input.model?.providerID, input.model?.modelID, input.variant);
    },
    event: async ({ event }) => {
      if (event.type === "session.created" && event.properties?.info?.parentID) {
        subagentSessions.add(event.properties.info.id);
        return;
      }
      if (event.type !== "session.updated") return;
      const info = event.properties?.info;
      if (!info || info.id !== current || !info.model) return;
      record(info.model.providerID, info.model.id, info.model.variant);
    },
  };
};
"#;

/// The environment that loads the plugin and tells it where to write.
pub(super) fn attach(conversation_id: &str) -> Vec<(String, String)> {
    let (Some(plugin), Some(state), Some(control)) = (
        materialize_plugin(),
        state_file(conversation_id),
        pacing_control::control_file(conversation_id),
    ) else {
        return Vec::new();
    };
    let inherited = std::env::var(CONFIG_CONTENT_VARIABLE).ok();
    vec![
        (
            CONTROL_FILE_VARIABLE.to_string(),
            control.to_string_lossy().into_owned(),
        ),
        (
            CONFIG_CONTENT_VARIABLE.to_string(),
            config_with_plugin(inherited.as_deref(), &file_url(&plugin)),
        ),
        (
            STATE_FILE_VARIABLE.to_string(),
            state.to_string_lossy().into_owned(),
        ),
    ]
}

/// What the plugin reported, else the configured model a fresh session opens
/// on.
pub(super) fn read(conversation_id: &str) -> Option<RunningModel> {
    let reported = read_session_state(conversation_id).and_then(|state| {
        Some(RunningModel {
            model: state.model?,
            effort: state.effort,
        })
    });
    reported.or_else(configured_model)
}

/// The models the user reaches for - the configured one, favourites and
/// recents from the picker state `OpenCode` saves - each described by the
/// models.dev catalog it caches (name, effort values).
pub(super) fn options() -> Vec<ModelOption> {
    let Some(home) = crate::util::home_directory() else {
        return Vec::new();
    };
    let picker_state: Option<PickerState> = read_as(
        &home
            .join(".local")
            .join("state")
            .join("opencode")
            .join("model.json"),
    );
    let catalog: Option<Catalog> =
        read_as(&home.join(".cache").join("opencode").join("models.json"));

    let mut ids: Vec<String> = configured_model_id().into_iter().collect();
    for id in picker_state.map_or_default(picker_model_ids) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids.into_iter()
        .map(|id| describe(&id, catalog.as_ref()))
        .collect()
}

/// The plugin on disk, rewritten only when its source changed.
fn materialize_plugin() -> Option<PathBuf> {
    let path = crate::util::pade_data_directory()?
        .join("opencode")
        .join(PLUGIN_FILE);
    crate::util::write_if_stale(&path, PLUGIN_SOURCE).ok()?;
    Some(path)
}

/// `file:///C:/...` - forward slashes, as a URL needs on every platform.
fn file_url(path: &Path) -> String {
    let forward_slashed = path.to_string_lossy().replace('\\', "/");
    format!("file:///{}", forward_slashed.trim_start_matches('/'))
}

/// Inline config adding the plugin - on top of any inline config PADE itself
/// was started with, so a user's own `OPENCODE_CONFIG_CONTENT` still applies.
fn config_with_plugin(inherited: Option<&str>, plugin_url: &str) -> String {
    let mut config = inherited
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    let plugins = config.as_object_mut().map(|object| {
        object
            .entry("plugin")
            .or_insert_with(|| serde_json::json!([]))
    });
    if let Some(serde_json::Value::Array(list)) = plugins {
        list.push(serde_json::Value::String(plugin_url.to_string()));
    }
    config.to_string()
}

/// The model the user's global config names - what a fresh session opens on.
fn configured_model() -> Option<RunningModel> {
    Some(RunningModel {
        model: configured_model_id()?,
        effort: None,
    })
}

fn configured_model_id() -> Option<String> {
    let path = crate::util::home_directory()?
        .join(".config")
        .join("opencode")
        .join(CONFIG_FILE);
    read_as::<UserConfig>(&path).map(|config| config.model)
}

/// What PADE reads of the user's `opencode.json`.
#[derive(Debug, Deserialize)]
struct UserConfig {
    model: String,
}

/// The picker state `OpenCode` saves.
#[derive(Debug, Deserialize)]
struct PickerState {
    #[serde(default, deserialize_with = "known_items")]
    favorite: Vec<PickedModel>,
    #[serde(default, deserialize_with = "known_items")]
    recent: Vec<PickedModel>,
}

#[derive(Debug, Deserialize)]
struct PickedModel {
    #[serde(rename = "providerID")]
    provider_id: String,
    #[serde(rename = "modelID")]
    model_id: String,
}

/// The models.dev catalog: providers by id.
type Catalog = HashMap<String, Lenient<CatalogProvider>>;

#[derive(Debug, Deserialize)]
struct CatalogProvider {
    #[serde(default, deserialize_with = "known_or_none")]
    models: Option<HashMap<String, Lenient<CatalogModel>>>,
}

#[derive(Debug, Deserialize)]
struct CatalogModel {
    #[serde(default, deserialize_with = "known_or_none")]
    name: Option<String>,
    #[serde(default, deserialize_with = "known_items")]
    reasoning_options: Vec<ReasoningOption>,
}

#[derive(Debug, Deserialize)]
struct ReasoningOption {
    #[serde(rename = "type", default, deserialize_with = "known_or_none")]
    kind: Option<String>,
    #[serde(default, deserialize_with = "known_items")]
    values: Vec<String>,
}

/// `provider/model` ids from the picker's favourites, then its recents.
fn picker_model_ids(picker_state: PickerState) -> Vec<String> {
    picker_state
        .favorite
        .into_iter()
        .chain(picker_state.recent)
        .map(|picked| format!("{}/{}", picked.provider_id, picked.model_id))
        .collect()
}

fn catalog_model<'catalog>(catalog: &'catalog Catalog, id: &str) -> Option<&'catalog CatalogModel> {
    let (provider, model) = id.split_once('/')?;
    let Lenient::Known(provider) = catalog.get(provider)? else {
        return None;
    };
    match provider.models.as_ref()?.get(model)? {
        Lenient::Known(entry) => Some(entry),
        Lenient::Other(_) => None,
    }
}

/// A `provider/model` id with its name and effort levels from the catalog,
/// or bare when the catalog doesn't know it.
fn describe(id: &str, catalog: Option<&Catalog>) -> ModelOption {
    let entry = catalog.and_then(|catalog| catalog_model(catalog, id));
    ModelOption {
        id: id.to_string(),
        name: entry
            .and_then(|entry| entry.name.as_deref())
            .unwrap_or(id)
            .to_string(),
        efforts: entry.map_or_default(effort_levels),
        recommended_effort: None,
    }
}

/// The values of a catalog entry's effort-kind reasoning option.
fn effort_levels(entry: &CatalogModel) -> Vec<EffortOption> {
    let effort_option = entry
        .reasoning_options
        .iter()
        .find(|option| option.kind.as_deref() == Some(EFFORT_OPTION_KIND));
    effort_option.map_or_default(|option| {
        option
            .values
            .iter()
            .map(|value| EffortOption::plain(value))
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use crate::agents::running_model::opencode::config_with_plugin;

    #[test]
    fn the_plugin_joins_an_inherited_inline_config() {
        let merged = config_with_plugin(Some(r#"{"plugin":["mine"],"theme":"x"}"#), "file:///p.js");
        let value: serde_json::Value = serde_json::from_str(&merged).expect("valid JSON");
        assert_eq!(value["plugin"], serde_json::json!(["mine", "file:///p.js"]));
        assert_eq!(value["theme"], "x");
    }

    #[test]
    fn without_one_the_plugin_stands_alone() {
        assert_eq!(
            config_with_plugin(None, "file:///p.js"),
            r#"{"plugin":["file:///p.js"]}"#
        );
    }
}
