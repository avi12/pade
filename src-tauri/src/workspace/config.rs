//! Agent config respect - surface (read-only for MVP) the config files the CLI
//! already uses, without shadowing them. Everything stays on disk; the ADE just
//! shows what's there. Editing writes back to the same files (planned).

use crate::util::off_worker;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::agents::{
    ID_AIDER, ID_ANTIGRAVITY, ID_CLAUDE, ID_CODEX, ID_COPILOT, ID_CURSOR, ID_MUSE, ID_OPENCODE,
    ID_QWEN,
};
use crate::util::validated::OptionalText;

/// What a surfaced config file holds, in the wire strings the frontend's
/// `ConfigFile` schema reads.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum ConfigKind {
    Instructions,
    Mcp,
    Settings,
}

/// The JSON key Claude, Copilot and Cursor all nest their MCP servers under.
const MCP_SERVERS_JSON_KEY: &str = "mcpServers";

/// A config file the ADE can surface: (relative path, kind, agents it applies
/// to). An empty agent list means it applies to every agent.
struct ConfigDefinition {
    relative_path: &'static str,
    kind: ConfigKind,
    agents: &'static [&'static str],
    mcp_format: Option<McpFormat>,
}

impl ConfigDefinition {
    fn applies_to(&self, agent: &str) -> bool {
        self.agents.is_empty() || self.agents.contains(&agent)
    }

    fn file_name(&self) -> &'static str {
        Path::new(self.relative_path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(self.relative_path)
    }
}

/// How a specific agent config represents its MCP server-name map.
/// One of the config files PADE shows, by its path inside a project.
#[derive(Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct ConfigFilePath(&'static ConfigDefinition);

impl TryFrom<String> for ConfigFilePath {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        KNOWN_CONFIG_FILES
            .iter()
            .find(|definition| definition.relative_path == value)
            .map(Self)
            .ok_or("not an allowed config file")
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum McpFormat {
    JsonObject { key: &'static str },
    TomlTables { key: &'static str },
}

/// Config files/dirs the ADE knows how to surface, in display order. Only the
/// files relevant to the active agent are shown - e.g. CLAUDE.md for Claude
/// Code, AGENTS.md for agents that follow that convention.
const KNOWN_CONFIG_FILES: &[ConfigDefinition] = &[
    ConfigDefinition {
        relative_path: "CLAUDE.md",
        kind: ConfigKind::Instructions,
        agents: &[ID_CLAUDE],
        mcp_format: None,
    },
    ConfigDefinition {
        relative_path: "AGENTS.md",
        kind: ConfigKind::Instructions,
        agents: &[ID_CODEX, ID_CURSOR, ID_ANTIGRAVITY, ID_AIDER, ID_MUSE],
        mcp_format: None,
    },
    ConfigDefinition {
        relative_path: "QWEN.md",
        kind: ConfigKind::Instructions,
        agents: &[ID_QWEN],
        mcp_format: None,
    },
    ConfigDefinition {
        relative_path: ".mcp.json",
        kind: ConfigKind::Mcp,
        agents: &[ID_CLAUDE, ID_COPILOT],
        mcp_format: Some(McpFormat::JsonObject {
            key: MCP_SERVERS_JSON_KEY,
        }),
    },
    ConfigDefinition {
        relative_path: ".github/mcp.json",
        kind: ConfigKind::Mcp,
        agents: &[ID_COPILOT],
        mcp_format: Some(McpFormat::JsonObject {
            key: MCP_SERVERS_JSON_KEY,
        }),
    },
    ConfigDefinition {
        relative_path: "opencode.json",
        kind: ConfigKind::Mcp,
        agents: &[ID_OPENCODE],
        mcp_format: Some(McpFormat::JsonObject { key: "mcp" }),
    },
    ConfigDefinition {
        relative_path: ".codex/config.toml",
        kind: ConfigKind::Mcp,
        agents: &[ID_CODEX],
        mcp_format: Some(McpFormat::TomlTables { key: "mcp_servers" }),
    },
    ConfigDefinition {
        relative_path: ".cursor/mcp.json",
        kind: ConfigKind::Mcp,
        agents: &[ID_CURSOR],
        mcp_format: Some(McpFormat::JsonObject {
            key: MCP_SERVERS_JSON_KEY,
        }),
    },
    ConfigDefinition {
        relative_path: ".claude/settings.json",
        kind: ConfigKind::Settings,
        agents: &[ID_CLAUDE],
        mcp_format: None,
    },
    ConfigDefinition {
        relative_path: ".claude/settings.local.json",
        kind: ConfigKind::Settings,
        agents: &[ID_CLAUDE],
        mcp_format: None,
    },
];

/// One MCP-server config file the ADE surfaces: its repo-relative path and the
/// agents whose servers it declares. The single source of truth for "which file
/// holds a project's MCP servers" - the watcher reads this to know what to watch
/// for added/removed servers (`mcp.rs`).
pub(crate) struct McpConfig {
    pub relative_path: &'static str,
    pub agents: &'static [&'static str],
    pub format: McpFormat,
}

/// Every known project-level MCP config file (e.g. `.mcp.json` for Claude),
/// drawn from the same [`KNOWN_CONFIG_FILES`] registry the config panel shows - no second
/// list to drift.
pub(crate) fn mcp_configs() -> impl Iterator<Item = McpConfig> {
    KNOWN_CONFIG_FILES
        .iter()
        .filter_map(|definition| definition.mcp_format.map(|format| (definition, format)))
        .map(|(definition, format)| McpConfig {
            relative_path: definition.relative_path,
            agents: definition.agents,
            format,
        })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfigFile {
    name: String,
    #[serde(rename = "rel")]
    relative_path: String,
    kind: ConfigKind,
    #[serde(rename = "exists")]
    is_present: bool,
}

fn project_root(
    window: &WebviewWindow,
    projects: &crate::platform::window::WindowProjects,
) -> Result<PathBuf, String> {
    projects.project_for(window.label()).map(PathBuf::from)
}

#[tauri::command]
pub(crate) async fn config_list(
    window: WebviewWindow,
    projects: tauri::State<'_, crate::platform::window::WindowProjects>,
    agent: OptionalText,
) -> Result<Vec<ConfigFile>, String> {
    let root = project_root(&window, &projects)?;
    off_worker(move || {
        let files = KNOWN_CONFIG_FILES
            .iter()
            .filter(|definition| definition.applies_to(agent.as_ref()))
            .map(|definition| ConfigFile {
                name: definition.file_name().to_string(),
                relative_path: definition.relative_path.to_string(),
                kind: definition.kind,
                is_present: root.join(definition.relative_path).is_file(),
            })
            .collect();
        Ok(files)
    })
    .await
}

/// Read one known config file. Guarded to the allowlist so this can never read
/// arbitrary paths from the frontend.
#[tauri::command]
pub(crate) async fn config_read(
    window: WebviewWindow,
    projects: tauri::State<'_, crate::platform::window::WindowProjects>,
    rel: ConfigFilePath,
) -> Result<String, String> {
    let path = project_root(&window, &projects)?.join(rel.0.relative_path);
    off_worker(move || std::fs::read_to_string(&path).map_err(|error| error.to_string())).await
}
