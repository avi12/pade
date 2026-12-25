//! What a hook pipes into the sink - the fields Claude and Codex hooks share,
//! each read only when it has the expected shape.

use serde::Deserialize;

use crate::util::lenient::known_or_none;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct HookReport {
    #[serde(deserialize_with = "known_or_none")]
    pub(super) hook_event_name: Option<String>,
    /// The agent's own id for the session.
    #[serde(deserialize_with = "known_or_none")]
    pub(super) session_id: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) model: Option<String>,
    /// The new model, on a model switch.
    #[serde(deserialize_with = "known_or_none")]
    pub(super) to_model: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) effort: Option<ReportedEffort>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) transcript_path: Option<String>,
    /// The subagent calling a tool, absent for the main thread.
    #[serde(deserialize_with = "known_or_none")]
    pub(super) agent_id: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) tool_name: Option<String>,
    /// The tool's own arguments, whose shape is the tool's.
    pub(super) tool_input: Option<serde_json::Value>,
    /// Why a turn ended on an API error (`server_error`, `rate_limit`, ...),
    /// on Claude's `StopFailure`.
    #[serde(deserialize_with = "known_or_none")]
    pub(super) error: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ReportedEffort {
    #[serde(default, deserialize_with = "known_or_none")]
    pub(super) level: Option<String>,
}
