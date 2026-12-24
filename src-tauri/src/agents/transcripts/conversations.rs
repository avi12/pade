//! Every recorded conversation of a project, across the agents that keep one
//! on disk - the list each CLI's own `/resume` picker shows, read straight off
//! their files so the sidebar can offer it without a terminal:
//!
//!   * Claude Code - `~/.claude/projects/<encoded project>/<id>.jsonl`, titled
//!     by the newest `custom-title` (a `/rename`) or `ai-title` record, which
//!     Claude re-appends near the end, else by the first prompt the person
//!     typed (never one of the user records Claude writes itself);
//!   * Codex - interactive rollouts whose `session_meta` names the project as
//!     their `cwd`, titled from `session_index.jsonl`;
//!   * Copilot - `~/.copilot/session-state/<id>/workspace.yaml`, by its `cwd`
//!     and `summary`.
//!
//! Claude and Copilot reopen a conversation through the id PADE pins at spawn
//! (`session_id_flag`), Codex through `codex resume <id>`.
//!
//! One submodule per agent reads its own files; this root holds the shape they
//! all build ([`RecordedConversation`]), the command, and the file-listing
//! helpers they share.

use crate::util::off_worker_or_default;
use std::fs::DirEntry;
use std::io::BufRead;
use std::path::Path;
use std::time::SystemTime;

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::agents::transcripts::conversation_watch::remember_listed_project;
use crate::util::joined;
use crate::util::validated::PathText;

mod claude;
mod codex;
mod copilot;
pub(in crate::agents) mod records;

pub(in crate::agents) use claude::{claude_transcript_title, user_turn, UserTurn, USER_RECORD};
pub(in crate::agents) use codex::{codex_rollout_cwd, codex_titles, CODEX_SESSION_INDEX};
pub(in crate::agents) use copilot::{
    copilot_workspace_cwd, copilot_workspace_summary, COPILOT_WORKSPACE_FILE,
};

#[cfg(test)]
use claude::{first_typed_prompt, transcript_title};
#[cfg(test)]
use copilot::yaml_value;

/// The most conversations listed for one project, newest first - `/resume`
/// pages its own list the same way.
const MAXIMUM_CONVERSATIONS: usize = 50;
/// How many of the newest files of each agent are inspected, so a long history
/// never turns one listing into a full scan.
const NEWEST_FILES_INSPECTED: usize = 256;
pub(in crate::agents) const TRANSCRIPT_EXTENSION: &str = "jsonl";

/// One recorded conversation, as the sidebar lists and reopens it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedConversation {
    agent_id: &'static str,
    /// The agent's own id for the conversation.
    conversation_id: String,
    title: Option<String>,
    /// Milliseconds since the Unix epoch.
    updated_at: u64,
    /// The launch arguments that reopen it, for an agent that isn't pinned by
    /// `conversation_id` at spawn.
    resume_arguments: Vec<String>,
}

/// `project`'s recorded conversations, newest first.
// `async` plus `spawn_blocking`: it reads many files, which must stay off the
// main thread.
#[tauri::command]
pub(crate) async fn agent_conversations(project: PathText) -> Vec<RecordedConversation> {
    remember_listed_project(project.as_str());
    off_worker_or_default(move || project_conversations(project.as_str())).await
}

fn project_conversations(project: &str) -> Vec<RecordedConversation> {
    let mut conversations = std::thread::scope(|scope| {
        let codex = scope.spawn(|| codex::codex_conversations(project));
        let copilot = scope.spawn(|| copilot::copilot_conversations(project));
        let mut conversations = claude::claude_conversations(project);
        conversations.extend(joined(codex));
        conversations.extend(joined(copilot));
        conversations
    });
    conversations.sort_by_key(|conversation| std::cmp::Reverse(conversation.updated_at));
    conversations.truncate(MAXIMUM_CONVERSATIONS);
    conversations
}

/// The newest entries first, bounded to the ones worth inspecting.
fn newest<T>(mut entries: Vec<(SystemTime, T)>) -> impl Iterator<Item = (SystemTime, T)> {
    entries.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    entries.into_iter().take(NEWEST_FILES_INSPECTED)
}

fn modified_time(path: &Path) -> Option<SystemTime> {
    path.metadata()
        .and_then(|metadata| metadata.modified())
        .ok()
}

/// A directory entry's modified time as the listing itself reports it - on
/// Windows that costs nothing, where [`modified_time`] opens the file.
fn listed_modified_time(entry: &DirEntry) -> Option<SystemTime> {
    entry
        .metadata()
        .and_then(|metadata| metadata.modified())
        .ok()
}

/// The JSON records of a transcript's lines, skipping any that don't parse (a
/// line cut by a bounded read).
fn records<Record: DeserializeOwned>(reader: impl BufRead) -> impl Iterator<Item = Record> {
    reader
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str(&line).ok())
}

/// `value` trimmed, `None` when nothing is left.
fn non_blank(value: String) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[cfg(test)]
mod tests;
