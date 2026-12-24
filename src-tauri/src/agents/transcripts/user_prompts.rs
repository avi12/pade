//! What the person asked a session lately, read from the agent's own log - how
//! session naming tells that the topic changed without spending a chat. Claude,
//! Codex and Copilot keep such a log; the other agents have none to read.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::agents::registry::boundary::AgentCommand;
use crate::agents::running_model::{copilot_event_log, reported_transcript};
use crate::agents::transcripts::conversations::records::TranscriptRecord;
use crate::agents::transcripts::conversations::{user_turn, UserTurn, USER_RECORD};
use crate::agents::transcripts::session_context::claude_session_log;
use crate::agents::{ID_CLAUDE, ID_CODEX, ID_COPILOT};
use crate::util::lenient::{known_items, known_or_none};
use crate::util::validated::Identifier;
use crate::util::{newest_in_tail, off_worker_or_default};

/// More than a person types between two looks at the log, a naming apart.
const MAXIMUM_PROMPTS: usize = 20;
/// Enough to say what a prompt is about; the rest is usually pasted output.
const MAXIMUM_PROMPT_CHARACTERS: usize = 2000;
const CODEX_USER_MESSAGE: &str = "user_message";
const CODEX_ITEM_COMPLETED: &str = "item_completed";
const CODEX_USER_ITEM: &str = "UserMessage";
const COPILOT_USER_MESSAGE: &str = "user.message";

/// One thing the person asked.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UserPrompt {
    /// The log's own timestamp: later prompts sort after earlier ones.
    asked_at: String,
    text: String,
}

/// The newest prompts of the conversation, oldest first. `None` when PADE has
/// no log of it to read.
#[tauri::command]
pub(crate) async fn session_user_prompts(
    command: AgentCommand,
    conversation_id: Identifier,
) -> Option<Vec<UserPrompt>> {
    off_worker_or_default(move || user_prompts(command.as_str(), conversation_id.as_str())).await
}

type LineReader = fn(&str) -> Option<UserPrompt>;

fn user_prompts(command: &str, conversation_id: &str) -> Option<Vec<UserPrompt>> {
    let (log, read): (Option<PathBuf>, LineReader) = match command {
        ID_CLAUDE => (
            claude_session_log(command, Some(conversation_id)),
            claude_prompt,
        ),
        ID_CODEX => (reported_transcript(conversation_id), codex_prompt),
        ID_COPILOT => (copilot_event_log(conversation_id), copilot_prompt),
        _ => return None,
    };
    let log = log.filter(|log| log.is_file())?;
    Some(newest_prompts(&log, read))
}

fn newest_prompts(log: &Path, read: LineReader) -> Vec<UserPrompt> {
    newest_in_tail(log, |tail| {
        let mut prompts: Vec<UserPrompt> = tail
            .lines()
            .rev()
            .filter_map(read)
            .take(MAXIMUM_PROMPTS)
            .collect();
        prompts.reverse();
        (!prompts.is_empty()).then_some(prompts)
    })
    .unwrap_or_default()
}

fn prompt(asked_at: Option<String>, text: &str) -> Option<UserPrompt> {
    let text: String = text
        .trim()
        .chars()
        .take(MAXIMUM_PROMPT_CHARACTERS)
        .collect();
    (!text.is_empty()).then_some(())?;
    Some(UserPrompt {
        asked_at: asked_at?,
        text,
    })
}

fn claude_prompt(line: &str) -> Option<UserPrompt> {
    let record: TranscriptRecord = serde_json::from_str(line).ok()?;
    let is_from_the_person =
        record.kind.as_deref() == Some(USER_RECORD) && record.is_sidechain != Some(true);
    if !is_from_the_person {
        return None;
    }

    match user_turn(&record)? {
        UserTurn::Typed(text) => prompt(record.timestamp, &text),
        UserTurn::Command(_) => None,
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct CodexLine {
    #[serde(deserialize_with = "known_or_none")]
    timestamp: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    payload: Option<CodexPayload>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct CodexPayload {
    #[serde(rename = "type", deserialize_with = "known_or_none")]
    kind: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    message: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    item: Option<CodexItem>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct CodexItem {
    #[serde(rename = "type", deserialize_with = "known_or_none")]
    kind: Option<String>,
    #[serde(deserialize_with = "known_items")]
    content: Vec<CodexPart>,
}

#[derive(Debug, Deserialize)]
struct CodexPart {
    #[serde(default, deserialize_with = "known_or_none")]
    text: Option<String>,
}

/// A prompt in either of the shapes Codex has recorded it in.
fn codex_prompt(line: &str) -> Option<UserPrompt> {
    let record: CodexLine = serde_json::from_str(line).ok()?;
    let payload = record.payload?;
    let text = match payload.kind.as_deref()? {
        CODEX_USER_MESSAGE => payload.message?,
        CODEX_ITEM_COMPLETED => {
            let item = payload
                .item
                .filter(|item| item.kind.as_deref() == Some(CODEX_USER_ITEM))?;
            let parts: Vec<String> = item
                .content
                .into_iter()
                .filter_map(|part| part.text)
                .collect();
            parts.join(" ")
        }
        _ => return None,
    };
    prompt(record.timestamp, &text)
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct CopilotLine {
    #[serde(rename = "type", deserialize_with = "known_or_none")]
    kind: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    timestamp: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    data: Option<CopilotData>,
}

#[derive(Debug, Deserialize)]
struct CopilotData {
    #[serde(default, deserialize_with = "known_or_none")]
    content: Option<String>,
}

fn copilot_prompt(line: &str) -> Option<UserPrompt> {
    let record: CopilotLine = serde_json::from_str(line).ok()?;
    let is_user_message = record.kind.as_deref() == Some(COPILOT_USER_MESSAGE);
    if !is_user_message {
        return None;
    }

    prompt(record.timestamp, &record.data?.content?)
}

#[cfg(test)]
mod tests {
    use crate::agents::transcripts::user_prompts::*;

    const ASKED_AT: &str = "2026-12-02T18:42:10.795Z";

    fn asked(text: &str) -> Option<UserPrompt> {
        Some(UserPrompt {
            asked_at: ASKED_AT.to_string(),
            text: text.to_string(),
        })
    }

    #[test]
    fn claude_keeps_what_was_typed_and_nothing_it_wrote_itself() {
        let line = |content: &str, extra: &str| {
            format!(
                r#"{{"type":"user","timestamp":"{ASKED_AT}"{extra},"message":{{"content":{content}}}}}"#
            )
        };
        assert_eq!(
            claude_prompt(&line(r#""תקן את ההתחברות""#, "")),
            asked("תקן את ההתחברות")
        );
        for ignored in [
            line(r#""<system-reminder>x</system-reminder>""#, ""),
            line(r#"[{"type":"tool_result","content":"ok"}]"#, ""),
            line(r#""subagent task""#, r#","isSidechain":true"#),
            line(r#""expanded skill""#, r#","isMeta":true"#),
        ] {
            assert_eq!(claude_prompt(&ignored), None, "{ignored}");
        }
    }

    #[test]
    fn codex_prompts_are_read_in_both_shapes() {
        let older = format!(
            r#"{{"timestamp":"{ASKED_AT}","type":"event_msg","payload":{{"type":"user_message","message":"Fix it"}}}}"#
        );
        let newer = format!(
            r#"{{"timestamp":"{ASKED_AT}","type":"event_msg","payload":{{"type":"item_completed","item":{{"type":"UserMessage","content":[{{"type":"text","text":"Fix it"}}]}}}}}}"#
        );
        let injected = format!(
            r#"{{"timestamp":"{ASKED_AT}","type":"response_item","payload":{{"type":"message","role":"user"}}}}"#
        );
        assert_eq!(codex_prompt(&older), asked("Fix it"));
        assert_eq!(codex_prompt(&newer), asked("Fix it"));
        assert_eq!(codex_prompt(&injected), None);
    }

    #[test]
    fn copilot_prompts_are_its_user_messages() {
        let line = format!(
            r#"{{"type":"user.message","timestamp":"{ASKED_AT}","data":{{"content":"say hi\n"}}}}"#
        );
        assert_eq!(copilot_prompt(&line), asked("say hi"));
        assert_eq!(copilot_prompt(r#"{"type":"assistant.message"}"#), None);
    }
}
