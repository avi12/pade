//! What hooks, plugins and PADE itself have reported for each session, kept as
//! one small JSON file per conversation: its shape (`SessionState`), how a
//! report folds into it (`fold`, `newer`) and the read and atomic-write helpers
//! every adapter goes through.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::agents::running_model::claude::STOP_FAILURE;
use crate::agents::running_model::hook_report::HookReport;
use crate::agents::running_model::{ModelChoice, RunningModel};
use crate::util::{now_milliseconds, with_file_lock, write_json_atomically};

/// PADE's data subfolder holding one state file per session, and that file's
/// extension - the watcher reads the session id back off the name.
pub(super) const STATE_DIRECTORY_NAME: &str = "agent-model";
pub(super) const STATE_FILE_EXTENSION: &str = ".json";

/// Fold one hook report into a session's state. The fields are the ones Claude
/// and Codex hooks share: `model` (or `to_model` on a model switch), an
/// `effort.level`, and the `transcript_path`.
pub(super) fn fold(state: SessionState, report: &HookReport, now: u64) -> SessionState {
    let reported_model = report.to_model.as_deref().or(report.model.as_deref());
    let reported_effort = report
        .effort
        .as_ref()
        .and_then(|effort| effort.level.as_deref());

    let mut next = state;
    // Only a different model is a switch: re-reporting the same one (every
    // Codex hook, Claude's SessionStart after a launch with `--model`) must not
    // date it later, or the saved effort would outrank the one it runs with.
    let is_model_switch = reported_model.is_some_and(|model| next.model.as_deref() != Some(model));
    if let Some(model) = reported_model.filter(|_| is_model_switch) {
        next.model = Some(model.to_string());
        next.model_at = now;
    }
    if let Some(effort) = reported_effort {
        next.effort = Some(effort.to_string());
        next.effort_at = now;
    }
    if let Some(transcript) = &report.transcript_path {
        next.transcript = Some(transcript.clone());
    }
    if let Some(agent_session) = &report.session_id {
        next.agent_session = Some(agent_session.clone());
    }
    // A turn ending on an API error is the session's newest failure; any other
    // turn event (a prompt, a clean stop) means it has moved past it.
    let is_turn_failure = report.hook_event_name.as_deref() == Some(STOP_FAILURE);
    if is_turn_failure {
        next.turn_failure = report.error.as_ref().map(|kind| TurnFailure {
            kind: kind.clone(),
            reported_at: now,
        });
    } else if report.hook_event_name.is_some() {
        next.turn_failure = None;
    }
    next
}

/// What hooks and plugins have reported for one session, each value stamped
/// with when it was reported (milliseconds since the epoch). This is the shape
/// of the per-session JSON file.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct SessionState {
    pub(super) model: Option<String>,
    pub(super) model_at: u64,
    pub(super) effort: Option<String>,
    pub(super) effort_at: u64,
    /// The agent's own transcript for this session, when its hooks name one.
    pub(super) transcript: Option<String>,
    /// The agent's own id for this session (a Codex thread, an `OpenCode`
    /// session) - what resuming it takes.
    pub(super) agent_session: Option<String>,
    /// The API error the session's newest turn ended on, if it did.
    pub(super) turn_failure: Option<TurnFailure>,
}

/// A turn that ended on an API error, as the agent's own hook reported it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnFailure {
    /// The agent's error type (`server_error`, `rate_limit`, `unknown`, ...).
    kind: String,
    /// When it was reported, in milliseconds since the epoch.
    reported_at: u64,
}

/// A value the agent saved to a settings file, dated by that file's last write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Saved {
    pub(super) value: String,
    pub(super) saved_at: u64,
}

/// The newer of a reported value and a saved one. `saved_from` is the earliest
/// moment the saved value can speak for this session - a model switch, say,
/// adopts the new model's saved level at the switch. A tie goes to the report,
/// which is about this session alone; the saved file is shared by every one.
pub(super) fn newer(
    reported: Option<(&str, u64)>,
    saved: Option<&Saved>,
    saved_from: u64,
) -> Option<String> {
    let Some(saved) = saved else {
        return reported.map(|(value, _)| value.to_string());
    };
    let saved_applies_at = saved.saved_at.max(saved_from);
    match reported {
        Some((value, reported_at)) if reported_at >= saved_applies_at => Some(value.to_string()),
        _ => Some(saved.value.clone()),
    }
}

/// A conversation id safe to use as a file name.
pub(super) fn is_plain_id(conversation_id: &str) -> bool {
    !conversation_id.is_empty()
        && conversation_id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
}

/// Where the sink and plugins keep one file per session.
pub(super) fn state_directory() -> Option<PathBuf> {
    Some(crate::util::pade_data_directory()?.join(STATE_DIRECTORY_NAME))
}

pub(super) fn state_file(conversation_id: &str) -> Option<PathBuf> {
    Some(state_directory()?.join(format!("{conversation_id}{STATE_FILE_EXTENSION}")))
}

pub(super) fn read_state(path: &Path) -> Option<SessionState> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

pub(super) fn read_session_state(conversation_id: &str) -> Option<SessionState> {
    read_state(&state_file(conversation_id)?)
}

/// The transcript the agent's own hooks last named for `conversation_id`,
/// when it still exists. A resumed Claude session writes under a new id of its
/// own, so this - not the id PADE pinned at launch - is where it really logs.
pub(crate) fn reported_transcript(conversation_id: &str) -> Option<PathBuf> {
    if !is_plain_id(conversation_id) {
        return None;
    }
    let transcript = PathBuf::from(read_session_state(conversation_id)?.transcript?);
    transcript.is_file().then_some(transcript)
}

/// Record a model / effort PADE itself put in place (at launch, or by a live
/// switch) as the session's newest report.
pub(super) fn record_choice(conversation_id: &str, choice: &ModelChoice) {
    let Some(path) = state_file(conversation_id) else {
        return;
    };
    let now = now_milliseconds();
    let recorded = update_state(&path, |mut state| {
        if let Some(model) = &choice.model {
            state.model = Some(model.clone());
            state.model_at = now;
        }
        if let Some(effort) = &choice.effort {
            state.effort = Some(effort.clone());
            state.effort_at = now;
        }
        state
    });
    if let Err(error) = recorded {
        eprintln!("pade: could not record the model choice: {error}");
    }
}

/// The model and effort PADE launched or switched the session on, for an agent
/// that reports nothing of its own.
pub(super) fn recorded_model(conversation_id: &str) -> Option<RunningModel> {
    let state = read_session_state(conversation_id)?;
    Some(RunningModel {
        model: state.model?,
        effort: state.effort,
    })
}

/// Record the agent's own id for the session, read from somewhere the next
/// launch overwrites (Antigravity's log).
pub(super) fn record_agent_session(conversation_id: &str, agent_session: &str) {
    let Some(path) = state_file(conversation_id) else {
        return;
    };
    let recorded = update_state(&path, |mut state| {
        state.agent_session = Some(agent_session.to_string());
        state
    });
    if let Err(error) = recorded {
        eprintln!("pade: could not record the agent's session id: {error}");
    }
}

/// Write through a sibling file and rename, so a reader never sees half a file.
pub(super) fn write_json(path: &Path, value: &impl Serialize) -> std::io::Result<()> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)?;
    }
    write_json_atomically(path, value)
}

/// Read a session's state, change it and write it back while holding the
/// file's cross-process lock: the agent's hooks each run as their own process,
/// and two folding at once would otherwise each drop the other's report.
pub(super) fn update_state(
    path: &Path,
    change: impl FnOnce(SessionState) -> SessionState,
) -> std::io::Result<()> {
    with_file_lock(path, || {
        let next = change(read_state(path).unwrap_or_default());
        write_json(path, &next)
    })?
}
