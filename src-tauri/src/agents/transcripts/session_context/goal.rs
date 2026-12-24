//! The condition of the newest `/goal` a session set, read from the user's own
//! log entries - what a handoff carries over to the successor.

use serde::Deserialize;

use crate::agents::transcripts::session_context::USER_ENTRY_KIND;

/// How Claude records a typed slash command in its log.
const GOAL_COMMAND_NAME: &str = "<command-name>/goal</command-name>";
const COMMAND_ARGUMENTS_START: &str = "<command-args>";
const COMMAND_ARGUMENTS_END: &str = "</command-args>";
/// The `/goal` arguments that clear a goal rather than set one.
const GOAL_CLEARING_ARGUMENTS: &[&str] = &["clear", "stop", "off", "reset", "none", "cancel"];

/// The newest `/goal` condition in a log's JSON lines, read from the user's own
/// entries only - a tool result quoting a `/goal` line never counts.
pub(super) fn newest_goal_in(lines: &str) -> Option<String> {
    let arguments = lines
        .lines()
        .rev()
        .filter(|line| line.contains(GOAL_COMMAND_NAME))
        .find_map(goal_arguments_of)?;
    let is_clearing = arguments.is_empty()
        || GOAL_CLEARING_ARGUMENTS
            .iter()
            .any(|clearing| arguments.eq_ignore_ascii_case(clearing));
    (!is_clearing).then_some(arguments)
}

/// The arguments of the `/goal` command a user log entry records.
fn goal_arguments_of(line: &str) -> Option<String> {
    let entry: UserEntry = serde_json::from_str(line).ok()?;
    let is_user_entry = entry.kind == USER_ENTRY_KIND;
    if !is_user_entry {
        return None;
    }
    let text = match &entry.message.content {
        UserContent::Text(text) => text.as_str(),
        UserContent::Blocks(blocks) => blocks
            .iter()
            .filter_map(|block| block.text.as_deref())
            .find(|text| text.contains(GOAL_COMMAND_NAME))?,
    };
    let (_, after_command) = text.split_once(GOAL_COMMAND_NAME)?;
    let (_, after_start) = after_command.split_once(COMMAND_ARGUMENTS_START)?;
    let (arguments, _) = after_start.split_once(COMMAND_ARGUMENTS_END)?;
    Some(arguments.trim().to_string())
}

/// A log entry, as far as a typed command in it goes.
#[derive(Debug, Deserialize)]
struct UserEntry {
    #[serde(rename = "type")]
    kind: String,
    message: UserMessage,
}

#[derive(Debug, Deserialize)]
struct UserMessage {
    content: UserContent,
}

/// A user turn's content: plain text, or blocks of which the text ones count.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum UserContent {
    Text(String),
    Blocks(Vec<ContentBlock>),
}

#[derive(Debug, Deserialize)]
struct ContentBlock {
    text: Option<String>,
}
