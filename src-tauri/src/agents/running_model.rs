//! Which model and reasoning effort each agent session is running, so its tab
//! can show it and switch it. PADE learns this from the agent itself, never by
//! reading the terminal screen.
//!
//! The flow, start to finish:
//!
//! 1. Launch: `attach` adds arguments and environment variables so the agent
//!    reports its model (and runs a model picked from the tab, if any).
//! 2. Report: the agent's hooks run PADE's own executable as a "sink"
//!    (`--agent-hook-sink`), or its plugin writes the report itself.
//! 3. Record: the sink folds the report into one small JSON file per session,
//!    named by the conversation id PADE passed in `PADE_CONVERSATION_ID`, then
//!    exits without opening a window.
//! 4. Notify: a file watcher (`init`) sees that file - or a settings file where
//!    `/model` and `/effort` save their choice - change, and emits an event.
//! 5. Read: the tab calls `agent_running_model`, which asks the agent's adapter
//!    for the newest model and effort.
//!
//! Every agent reports differently, so each has an adapter module:
//!
//!   * Claude - hooks inside PADE's one `--settings` layer (`claude`);
//!   * Codex - trusted hooks passed with `-c`, plus its per-turn rollout log
//!     and `config.toml` (`codex`);
//!   * Copilot - its own per-session event log, found by the id PADE pins at
//!     launch (`copilot`);
//!   * `OpenCode` - a per-launch plugin selected through its environment
//!     (`opencode`);
//!   * Antigravity - a per-launch log file, plus `agy models` for the catalog
//!     (`antigravity`).
//!
//! Grok Build, Muse Code, Qwen Code and aider take a model by launch flag
//! only (`launch_flags`): a tab shows the model PADE launched it on. Cursor's
//! CLI documents no model or effort flag PADE could verify, so it has none.

mod antigravity;
mod claude;
mod codex;
mod copilot;
pub(crate) use copilot::event_log as copilot_event_log;
pub(crate) use copilot::session_root as copilot_session_root;
mod hook_report;
mod hook_sink;
mod launch_flags;
mod opencode;
pub(crate) mod pacing_control;
mod sink;
mod state;
mod watch;

pub(crate) use sink::run_hook_sink_if_requested;
pub(crate) use state::reported_transcript;
pub(crate) use watch::init;

use crate::util::off_worker;
use crate::util::off_worker_or_default;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Manager};

use crate::agents::registry::boundary::AgentCommand;
use crate::agents::{ID_ANTIGRAVITY, ID_CLAUDE, ID_CODEX, ID_COPILOT, ID_OPENCODE};
use crate::util::validated::Identifier;
use crate::util::{days_since_epoch, milliseconds_since_unix_epoch};
use sink::{hook_command, HookShell};
use state::{
    is_plain_id, newer, read_session_state, record_choice, recorded_model, state_directory,
    state_file, write_json, Saved, SessionState, STATE_FILE_EXTENSION,
};

const MILLISECOND_DIGITS: usize = 3;
const HOURS_PER_DAY: i64 = 24;
const MINUTES_PER_HOUR: i64 = 60;
const MILLISECONDS_PER_MINUTE: i64 = 60_000;
const MILLISECONDS_PER_SECOND: i64 = 1000;

/// The variable naming the PADE conversation a launch belongs to, inherited by
/// every hook and plugin the agent runs.
const CONVERSATION_VARIABLE: &str = "PADE_CONVERSATION_ID";
/// Longest model id or effort level a choice may carry. Catalog ids are a few
/// dozen characters; this only bounds what reaches a command line.
const MAXIMUM_CHOICE_LENGTH: usize = 128;
/// The launch flags Claude and Copilot share for a picked model and effort.
const MODEL_FLAG: &str = "--model";
const EFFORT_FLAG: &str = "--effort";
/// `OpenCode`'s launch flag for a picked model.
const OPENCODE_MODEL_FLAG: &str = "-m";
/// How Codex and `OpenCode` take the session id to resume.
const CODEX_RESUME_SUBCOMMAND: &str = "resume";
const OPENCODE_SESSION_FLAG: &str = "--session";
const ANTIGRAVITY_CONVERSATION_FLAG: &str = "--conversation";

/// A session's model and effort as the agent reported them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunningModel {
    model: String,
    effort: Option<String>,
}

/// One model an agent offers, as its own catalog describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelOption {
    id: String,
    /// The agent's own display name ("Opus 5.5"), or the id when it has none.
    name: String,
    /// The effort levels this model takes, lowest first - empty for a model
    /// without one.
    efforts: Vec<EffortOption>,
    /// The level the agent recommends for this model, when it names one.
    recommended_effort: Option<String>,
}

/// One effort level a model takes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EffortOption {
    id: String,
    /// The agent's own label ("Extra" for Claude's `xhigh`), else the id.
    name: String,
}

impl EffortOption {
    /// A level whose label is its id.
    fn plain(id: &str) -> Self {
        Self {
            id: id.to_string(),
            name: id.to_string(),
        }
    }
}

/// A model and effort picked from the tab, for one session alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
}

impl ModelChoice {
    /// Whether every part is a short, plain token - safe to put on a command
    /// line or type into a session.
    pub fn is_well_formed(&self) -> bool {
        [&self.model, &self.effort]
            .into_iter()
            .flatten()
            .all(|value| is_plain_token(value))
    }
}

/// How a picked model reaches a running session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SwitchOutcome {
    /// Switched in place - the process, its draft and its running work kept.
    Applied,
    /// The agent can't switch in place; relaunch it on its conversation with
    /// the choice as launch flags (`attach`) once it is idle.
    NeedsRestart,
    /// The agent can neither switch in place nor resume its conversation, so a
    /// relaunch would lose it: the choice waits for the session's next launch.
    NextLaunch,
}

/// What a session runs, plus the session-wide mode that rides on its effort.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionModel {
    #[serde(flatten)]
    running: RunningModel,
    /// Claude's Ultracode (multi-agent orchestration) is on for the session.
    #[serde(rename = "ultracode")]
    is_ultracode: bool,
}

/// The model and effort `command`'s session `conversation_id` is running, or
/// `None` when the agent has reported nothing PADE can read. Off the UI thread:
/// it reads files.
///
/// `session_id` names the terminal session, for an Antigravity session started
/// without its own log (by an older PTY host): its `agy` process is found
/// under the session's process and read from the log `agy` keeps itself.
#[tauri::command]
pub(crate) async fn agent_running_model(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, crate::terminal::pty_host::client::HostClient>,
    command: AgentCommand,
    conversation_id: Identifier,
    session_id: Option<Identifier>,
) -> Result<Option<SessionModel>, String> {
    let is_antigravity = agent_of(command.as_str()) == ID_ANTIGRAVITY;
    let root_process = match session_id.filter(|_| is_antigravity) {
        Some(session_id) => host
            .root_process_id(window.label(), session_id.as_str())
            .await
            .ok()
            .flatten(),
        None => None,
    };
    Ok(off_worker_or_default(move || {
        if let Some(root) = root_process {
            antigravity::adopt_process_log(conversation_id.as_str(), root);
        }
        let is_claude = command.as_str() == ID_CLAUDE;
        let is_switchable_conversation = is_claude && is_plain_id(conversation_id.as_str());
        if is_switchable_conversation {
            let (running, is_ultracode) = claude::read_with_ultracode(conversation_id.as_str())?;
            return Some(SessionModel {
                running,
                is_ultracode,
            });
        }
        let running = read(command.as_str(), conversation_id.as_str())?;
        Some(SessionModel {
            running,
            is_ultracode: false,
        })
    })
    .await)
}

/// The API error `conversation_id`'s newest turn ended on, as the agent's own
/// hook reported it (Claude's `StopFailure`); `None` when it didn't, or the
/// agent reports no such thing. Off the UI thread: it reads a file.
#[tauri::command]
pub(crate) async fn agent_turn_failure(conversation_id: Identifier) -> Option<state::TurnFailure> {
    off_worker_or_default(move || {
        let is_plain = is_plain_id(conversation_id.as_str());
        if !is_plain {
            return None;
        }
        read_session_state(conversation_id.as_str())?.turn_failure
    })
    .await
}

/// The models `command` offers to switch to, from the agent's own local
/// catalog. Empty for an agent PADE can't read one for. Off the UI thread: it
/// reads files.
#[tauri::command]
pub(crate) async fn agent_model_options(command: AgentCommand) -> Vec<ModelOption> {
    off_worker_or_default(move || match agent_of(command.as_str()) {
        ID_CLAUDE => claude::options(),
        ID_CODEX => codex::options(),
        ID_COPILOT => copilot::options(),
        ID_OPENCODE => opencode::options(),
        ID_ANTIGRAVITY => antigravity::options(),
        other => launch_flags::options(other).unwrap_or_default(),
    })
    .await
}

/// Apply a model and effort picked from the tab to a running session. Claude
/// switches in place (typed commands, confirmed through its settings file);
/// an agent that resumes its conversation answers `NeedsRestart`, any other
/// `NextLaunch`. Off the UI thread: it types,
/// waits on a file, and restores the user's saved default.
#[tauri::command]
pub(crate) async fn agent_apply_model(
    app: AppHandle,
    window: tauri::WebviewWindow,
    session_id: Identifier,
    command: AgentCommand,
    conversation_id: Identifier,
    choice: ModelChoice,
) -> Result<SwitchOutcome, String> {
    let can_switch_in_place = command.as_str() == ID_CLAUDE;
    if !can_switch_in_place {
        let outcome = if can_resume(command.as_str()) {
            SwitchOutcome::NeedsRestart
        } else {
            SwitchOutcome::NextLaunch
        };
        return Ok(outcome);
    }
    let is_rejected_request = !choice.is_well_formed() || !is_plain_id(conversation_id.as_str());
    if is_rejected_request {
        return Err("that model choice isn't valid".into());
    }

    let owner = window.label().to_string();
    off_worker(move || {
        let host = app.state::<crate::terminal::pty_host::client::HostClient>();
        // On the blocking pool, so waiting here for each keystroke's round trip
        // to the PTY host holds no async worker.
        let type_keys = |keys: &str| {
            tauri::async_runtime::block_on(crate::terminal::pty::write_input(
                &host,
                &owner,
                session_id.as_str(),
                keys,
            ))
        };
        claude::apply_live(conversation_id.as_str(), &choice, &type_keys)
            .map(|()| SwitchOutcome::Applied)
    })
    .await
}

/// Prepare a launch of `program` so it reports its model - and, when a model
/// was picked for this session, runs it: adapter arguments are added to
/// `arguments`, and the environment to set is returned.
pub(crate) fn attach(
    program: &str,
    conversation_id: Option<&str>,
    choice: Option<&ModelChoice>,
    arguments: &mut Vec<String>,
) -> Vec<(String, String)> {
    let choice = choice.filter(|choice| choice.is_well_formed());
    if let Some(choice) = choice {
        arguments.extend(launch_arguments(program, choice));
    }
    let Some(conversation_id) = conversation_id.filter(|id| is_plain_id(id)) else {
        return Vec::new();
    };
    // The launch runs the choice from its first moment - before any hook could
    // report it - so it is this session's newest report already.
    if let Some(choice) = choice {
        record_choice(conversation_id, choice);
    }

    let mut environment = vec![(
        CONVERSATION_VARIABLE.to_string(),
        conversation_id.to_string(),
    )];
    match agent_of(program) {
        ID_CLAUDE => claude::attach(arguments),
        ID_CODEX => codex::attach(arguments),
        ID_OPENCODE => environment.extend(opencode::attach(conversation_id)),
        ID_ANTIGRAVITY => antigravity::attach(conversation_id, arguments),
        _ => {}
    }
    environment
}

/// The arguments that reopen `command`'s session for `conversation_id` by the
/// agent's own session id, as its hooks or plugin reported it - exact, unlike
/// guessing the newest conversation in the working directory. `None` when the
/// agent pins sessions by PADE's id already (Claude, Copilot) or never reported.
pub(crate) fn resume_arguments(command: &str, conversation_id: &str) -> Option<Vec<String>> {
    session_resume_arguments(command, agent_session(command, conversation_id)?)
}

/// The agent's own id for PADE's conversation: Antigravity's log names it,
/// every other agent's hooks or plugin report it.
fn agent_session(command: &str, conversation_id: &str) -> Option<String> {
    let is_antigravity = agent_of(command) == ID_ANTIGRAVITY;
    let logged = is_antigravity
        .then(|| antigravity::conversation(conversation_id))
        .flatten();
    logged.or_else(|| read_session_state(conversation_id)?.agent_session)
}

/// The registry id of the agent `command` runs (`agy` is Antigravity). Every
/// other agent's command is its id.
fn agent_of(command: &str) -> &str {
    crate::agents::id_for_command(command).unwrap_or(command)
}

/// The id `command` itself resumes PADE's conversation `conversation_id` by:
/// PADE's own id for an agent pinned to it (Claude, Copilot), else the session
/// id the agent reported, `None` while it has not.
pub(crate) fn resumable_conversation_id(command: &str, conversation_id: &str) -> Option<String> {
    let is_pinned_to_pade = crate::agents::session_id_flag(command).is_some();
    if is_pinned_to_pade {
        return Some(conversation_id.to_string());
    }
    agent_session(command, conversation_id)
}

/// The arguments that reopen `command`'s session `agent_session` by the
/// agent's own id - the one place each agent's resume flag is spelled. `None`
/// for an agent that doesn't resume that way.
pub(crate) fn session_resume_arguments(
    command: &str,
    agent_session: String,
) -> Option<Vec<String>> {
    Some(vec![resume_flag(command)?.to_string(), agent_session])
}

/// The flag (or subcommand) that reopens `command`'s session by its own id.
fn resume_flag(command: &str) -> Option<&'static str> {
    match agent_of(command) {
        ID_CODEX => Some(CODEX_RESUME_SUBCOMMAND),
        ID_OPENCODE => Some(OPENCODE_SESSION_FLAG),
        ID_ANTIGRAVITY => Some(ANTIGRAVITY_CONVERSATION_FLAG),
        _ => None,
    }
}

/// Whether a relaunch of `command` can come back to the same conversation.
fn can_resume(command: &str) -> bool {
    crate::agents::session_id_flag(command).is_some() || resume_flag(command).is_some()
}

fn read(command: &str, conversation_id: &str) -> Option<RunningModel> {
    if !is_plain_id(conversation_id) {
        return None;
    }
    match agent_of(command) {
        ID_CLAUDE => claude::read(conversation_id),
        ID_CODEX => codex::read(conversation_id),
        ID_COPILOT => copilot::read(conversation_id),
        ID_OPENCODE => opencode::read(conversation_id),
        ID_ANTIGRAVITY => antigravity::read(conversation_id),
        _ => recorded_model(conversation_id),
    }
}

/// A non-empty, bounded value of plain characters - nothing a shell or a TUI
/// would read as anything but text.
fn is_plain_token(value: &str) -> bool {
    let has_valid_length = !value.is_empty() && value.len() <= MAXIMUM_CHOICE_LENGTH;
    has_valid_length && value.chars().all(is_token_character)
}

fn is_token_character(character: char) -> bool {
    character.is_ascii_alphanumeric()
        || matches!(character, '-' | '_' | '.' | '/' | ':' | '[' | ']')
}

/// The launch flags that run `choice` for one session without saving it as
/// the agent's default (each verified on the versions in the adapter notes).
fn launch_arguments(program: &str, choice: &ModelChoice) -> Vec<String> {
    let model = choice.model.as_deref();
    let effort = choice.effort.as_deref();
    let flag_pairs = match agent_of(program) {
        ID_CLAUDE | ID_COPILOT | ID_ANTIGRAVITY => model_and_effort_flags(model, effort),
        ID_CODEX => codex::choice_overrides(model, effort),
        // OpenCode's TUI takes no effort flag; the variant follows the model's
        // own default until picked inside it.
        ID_OPENCODE => model
            .map(|model| (OPENCODE_MODEL_FLAG, model.to_string()))
            .into_iter()
            .collect(),
        other => launch_flags::launch_flags(other, model, effort).unwrap_or_default(),
    };

    flag_pairs
        .into_iter()
        .flat_map(|(flag, value)| [flag.to_string(), value])
        .collect()
}

fn model_and_effort_flags(
    model: Option<&str>,
    effort: Option<&str>,
) -> Vec<(&'static str, String)> {
    let model_flag = model.map(|model| (MODEL_FLAG, model.to_string()));
    let effort_flag = effort.map(|effort| (EFFORT_FLAG, effort.to_string()));
    model_flag.into_iter().chain(effort_flag).collect()
}

pub(super) fn modified_milliseconds(path: &Path) -> Option<u64> {
    Some(milliseconds_since_unix_epoch(
        std::fs::metadata(path).ok()?.modified().ok()?,
    ))
}

/// Milliseconds since the epoch for an RFC 3339 UTC timestamp as agents write
/// them (`2026-10-12T01:28:38.123Z`). Hand-rolled to keep a date crate out.
pub(super) fn timestamp_milliseconds(timestamp: &str) -> Option<u64> {
    let (date, time) = timestamp.strip_suffix('Z')?.split_once('T')?;
    let [year, month, day] = three_numbers(date, '-')?;
    let (clock, fraction) = time.split_once('.').unwrap_or((time, "0"));
    let [hour, minute, second] = three_numbers(clock, ':')?;
    let milliseconds: i64 = format!("{fraction:0<3}")
        .get(..MILLISECOND_DIGITS)?
        .parse()
        .ok()?;

    let days = days_since_epoch(year, month, day);
    let total = ((days * HOURS_PER_DAY + hour) * MINUTES_PER_HOUR + minute)
        * MILLISECONDS_PER_MINUTE
        + second * MILLISECONDS_PER_SECOND
        + milliseconds;
    u64::try_from(total).ok()
}

/// The first three `separator`-separated numbers in `text` (`2026-10-12`).
fn three_numbers(text: &str, separator: char) -> Option<[i64; 3]> {
    let mut parts = text.split(separator).map(str::parse::<i64>);
    Some([
        parts.next()?.ok()?,
        parts.next()?.ok()?,
        parts.next()?.ok()?,
    ])
}

#[cfg(test)]
mod tests;
