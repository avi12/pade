//! Agents PADE drives by launch flags alone: Grok Build, Muse Code, Qwen Code
//! and aider. None reports its model per session in a way PADE can tie to a
//! conversation, so a tab shows the model it launched the session on, and a
//! switch relaunches it with new flags.
//!
//! Each agent's flags and effort levels come from its own docs (checked
//! 2026-12-24; none was installed to run):
//!
//! - Grok Build: `-m <model>`, `--effort <level>`; `/effort` offers low to
//!   xhigh. Models from `[models] default` in `~/.grok/config.toml` and the
//!   `current_model_id` of recent sessions' `summary.json`.
//! - Muse Code: `--model <id>`, `--reasoning-effort <level>`, default
//!   `muse-spark-1.2` at `high`. No catalog on disk.
//! - Qwen Code: `-m <model>`, no effort flag (effort lives only in settings).
//!   Models from `model.name` and `modelProviders` in `~/.qwen/settings.json`.
//! - aider: `--model <name>`, `--reasoning-effort <level>`. Models from
//!   `AIDER_MODEL` and `model:` in `~/.aider.conf.yml`.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::agents::running_model::{EffortOption, ModelOption};
use crate::agents::{ID_AIDER, ID_GROK, ID_MUSE, ID_QWEN};

/// How many recent Grok sessions to mine for models.
const RECENT_GROK_SESSIONS: usize = 20;
const GROK_HOME_VARIABLE: &str = "GROK_HOME";
const GROK_DIRECTORY: &str = ".grok";
const GROK_CONFIG: &str = "config.toml";
const GROK_SESSIONS: &str = "sessions";
const GROK_SESSION_SUMMARY: &str = "summary.json";
const MUSE_DEFAULT_MODEL: &str = "muse-spark-1.2";
const MUSE_DEFAULT_EFFORT: &str = "high";
const QWEN_SETTINGS: [&str; 2] = [".qwen", "settings.json"];
const AIDER_MODEL_VARIABLE: &str = "AIDER_MODEL";
const AIDER_CONFIG: &str = ".aider.conf.yml";
const AIDER_MODEL_KEY: &str = "model:";
/// The key a `modelProviders` entry names its model by.
const PROVIDER_MODEL_KEY: &str = "id";

/// One agent's launch flags and effort levels, as its docs give them.
struct FlagAgent {
    id: &'static str,
    model_flag: &'static str,
    /// `None` for an agent whose effort can't be set per launch.
    effort_flag: Option<&'static str>,
    /// The levels the effort flag takes, lowest first.
    efforts: &'static [&'static str],
    recommended_effort: Option<&'static str>,
    /// The models the user has configured or used, newest first.
    models: fn() -> Vec<String>,
}

const AGENTS: [FlagAgent; 4] = [
    FlagAgent {
        id: ID_GROK,
        model_flag: "-m",
        effort_flag: Some("--effort"),
        efforts: &["low", "medium", "high", "xhigh"],
        recommended_effort: None,
        models: grok_models,
    },
    FlagAgent {
        id: ID_MUSE,
        model_flag: "--model",
        effort_flag: Some("--reasoning-effort"),
        efforts: &["minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
        recommended_effort: Some(MUSE_DEFAULT_EFFORT),
        models: muse_models,
    },
    FlagAgent {
        id: ID_QWEN,
        model_flag: "-m",
        effort_flag: None,
        efforts: &[],
        recommended_effort: None,
        models: qwen_models,
    },
    FlagAgent {
        id: ID_AIDER,
        model_flag: "--model",
        effort_flag: Some("--reasoning-effort"),
        efforts: &["low", "medium", "high"],
        recommended_effort: None,
        models: aider_models,
    },
];

fn agent(id: &str) -> Option<&'static FlagAgent> {
    AGENTS.iter().find(|agent| agent.id == id)
}

/// The models agent `id` offers, `None` for an agent not driven by flags.
pub(super) fn options(id: &str) -> Option<Vec<ModelOption>> {
    let agent = agent(id)?;
    let mut models: Vec<String> = Vec::new();
    for model in (agent.models)() {
        if !models.contains(&model) {
            models.push(model);
        }
    }
    Some(
        models
            .into_iter()
            .map(|model| ModelOption {
                name: model.clone(),
                id: model,
                efforts: agent
                    .efforts
                    .iter()
                    .copied()
                    .map(EffortOption::plain)
                    .collect(),
                recommended_effort: agent.recommended_effort.map(str::to_string),
            })
            .collect(),
    )
}

/// The flags that run `model` and `effort` for one launch of agent `id`.
pub(super) fn launch_flags(
    id: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Option<Vec<(&'static str, String)>> {
    let agent = agent(id)?;
    let model_flag = model.map(|model| (agent.model_flag, model.to_string()));
    let effort_flag = agent
        .effort_flag
        .zip(effort)
        .map(|(flag, effort)| (flag, effort.to_string()));
    Some(model_flag.into_iter().chain(effort_flag).collect())
}

fn grok_home() -> Option<PathBuf> {
    std::env::var_os(GROK_HOME_VARIABLE)
        .map(PathBuf::from)
        .or_else(|| Some(crate::util::home_directory()?.join(GROK_DIRECTORY)))
}

fn grok_models() -> Vec<String> {
    let Some(home) = grok_home() else {
        return Vec::new();
    };
    let configured = grok_default_model(&home.join(GROK_CONFIG));
    configured
        .into_iter()
        .chain(grok_session_models(&home.join(GROK_SESSIONS)))
        .collect()
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct GrokConfig {
    models: GrokModels,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct GrokModels {
    default: Option<String>,
}

fn grok_default_model(config: &Path) -> Option<String> {
    let text = std::fs::read_to_string(config).ok()?;
    toml::from_str::<GrokConfig>(&text).ok()?.models.default
}

#[derive(Debug, Deserialize)]
struct GrokSummary {
    current_model_id: Option<String>,
}

/// The models recent sessions ran, newest first: one folder per working
/// directory, one per session inside it.
fn grok_session_models(sessions: &Path) -> Vec<String> {
    let mut summaries: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let Ok(directories) = std::fs::read_dir(sessions) else {
        return Vec::new();
    };
    for directory in directories.flatten() {
        let Ok(session_folders) = std::fs::read_dir(directory.path()) else {
            continue;
        };
        for session in session_folders.flatten() {
            let summary = session.path().join(GROK_SESSION_SUMMARY);
            let Ok(modified) = std::fs::metadata(&summary).and_then(|data| data.modified()) else {
                continue;
            };
            summaries.push((modified, summary));
        }
    }
    summaries.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    summaries
        .into_iter()
        .take(RECENT_GROK_SESSIONS)
        .filter_map(|(_, summary)| {
            let text = std::fs::read_to_string(summary).ok()?;
            serde_json::from_str::<GrokSummary>(&text)
                .ok()?
                .current_model_id
        })
        .collect()
}

fn muse_models() -> Vec<String> {
    vec![MUSE_DEFAULT_MODEL.to_string()]
}

fn qwen_models() -> Vec<String> {
    let Some(settings) = crate::util::home_directory().map(|home| {
        QWEN_SETTINGS
            .iter()
            .fold(home, |path, part| path.join(part))
    }) else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(settings) else {
        return Vec::new();
    };
    qwen_models_in(&text)
}

/// The configured model, then every model `modelProviders` lists. The docs
/// don't spell out how providers nest, so any `id` inside counts.
fn qwen_models_in(settings: &str) -> Vec<String> {
    let Ok(settings) = serde_json::from_str::<serde_json::Value>(settings) else {
        return Vec::new();
    };
    let configured = settings
        .pointer("/model/name")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    let mut models: Vec<String> = configured.into_iter().collect();
    if let Some(providers) = settings.get("modelProviders") {
        collect_ids(providers, &mut models);
    }
    models
}

fn collect_ids(value: &serde_json::Value, ids: &mut Vec<String>) {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            serde_json::Value::Object(fields) => {
                if let Some(id) = fields.get(PROVIDER_MODEL_KEY).and_then(|id| id.as_str()) {
                    ids.push(id.to_string());
                }
                pending.extend(fields.values().rev());
            }
            serde_json::Value::Array(items) => pending.extend(items.iter().rev()),
            _ => {}
        }
    }
}

fn aider_models() -> Vec<String> {
    let from_environment = std::env::var(AIDER_MODEL_VARIABLE).ok();
    let configured = crate::util::home_directory()
        .and_then(|home| std::fs::read_to_string(home.join(AIDER_CONFIG)).ok())
        .and_then(|text| aider_model_in(&text));
    from_environment.into_iter().chain(configured).collect()
}

/// The top-level `model:` line of aider's YAML config.
fn aider_model_in(config: &str) -> Option<String> {
    config.lines().find_map(|line| {
        let value = line.strip_prefix(AIDER_MODEL_KEY)?;
        let model = value.trim().trim_matches(['"', '\'']);
        let is_model = !model.is_empty();
        is_model.then(|| model.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qwen_offers_its_configured_model_then_its_providers() {
        let settings = r#"{"model":{"name":"qwen3-coder-plus"},
            "modelProviders":{"openai":[{"id":"gpt-5.6","baseUrl":"x"},{"id":"qwen3-max"}]}}"#;
        assert_eq!(
            qwen_models_in(settings),
            ["qwen3-coder-plus", "gpt-5.6", "qwen3-max"]
        );
    }

    #[test]
    fn aider_reads_only_the_top_level_model_line() {
        let config = "# model: commented\nweak-model: haiku\nmodel: 'sonnet'\n";
        assert_eq!(aider_model_in(config).as_deref(), Some("sonnet"));
    }

    #[test]
    fn an_agent_without_an_effort_flag_takes_only_the_model() {
        assert_eq!(
            launch_flags(ID_QWEN, Some("qwen3-max"), Some("high")),
            Some(vec![("-m", "qwen3-max".to_string())])
        );
    }

    #[test]
    fn muse_always_offers_its_default_model() {
        let options = options(ID_MUSE).expect("muse is driven by flags");
        assert_eq!(options.len(), 1);
    }
}
