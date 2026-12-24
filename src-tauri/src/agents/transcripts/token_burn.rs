//! How many tokens a Claude session spent lately, read off its own transcripts -
//! the measured load usage pacing shares an account's slowdown by, instead of
//! guessing it from the model and the time the session spent working.
//!
//! Claude Code logs every reply's exact `usage` in the session's transcript, and
//! each subagent's replies in a transcript of its own beside it
//! (`<conversation>/subagents/agent-<id>.jsonl`), so the session's whole spend is
//! the sum over both. Each subagent's share is kept apart, under the id its
//! hooks report, so usage pacing can hold back one subagent on its own. Two
//! things keep the sum honest and cheap:
//!
//!   * Claude writes one line per content block of a reply, each repeating the
//!     reply's usage, so a reply counts once by its message id and request id
//!     together (as `ccusage` does). The repeats are not identical, though: the
//!     input and cache counts are, but `output_tokens` grows block by block and
//!     only the reply's last line holds its final count (measured on this
//!     machine: two in three replies). The backwards read meets that last line
//!     first, so counting the first line seen keeps the final count - where a
//!     forward read's first line would keep an early, far smaller one.
//!   * The window is recent and a transcript grows all session long, so each
//!     file is read backwards from its end, a chunk at a time, and the read stops
//!     at the first entry older than the window - the cost is the window, never
//!     the whole file. A subagent transcript untouched since the window began is
//!     not opened at all.
//!
//! Only Claude keeps such a log (see `session_context`); any other agent
//! measures nothing, which the caller reads as "estimate instead".

use crate::util::off_worker;
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::agents::registry::boundary::AgentCommand;
use crate::agents::running_model::pacing_control::EpochMilliseconds;
use crate::agents::running_model::{modified_milliseconds, timestamp_milliseconds};
use crate::agents::transcripts::conversations::TRANSCRIPT_EXTENSION;
use crate::agents::transcripts::session_context::{
    claude_session_log, LogLine, TokenUsage, SYNTHETIC_MODEL,
};
use crate::util::lenient::{known_or_none, read_as};
use crate::util::map_then_in_order;
use crate::util::validated::Identifier;

mod reverse_lines;

use reverse_lines::{ReadLimits, ReverseLines};

/// The folder beside a transcript (named by its conversation) that holds its
/// subagents' transcripts.
const SUBAGENTS_DIRECTORY: &str = "subagents";
/// A subagent transcript is `agent-<id>.jsonl`, `<id>` being the `agent_id`
/// Claude's hooks report for the subagent's tool calls.
const SUBAGENT_TRANSCRIPT_PREFIX: &str = "agent-";
/// The metadata beside a subagent transcript: `agent-<id>.meta.json`.
const SUBAGENT_META_EXTENSION: &str = "meta.json";

const READ_LIMITS: ReadLimits = ReadLimits {
    chunk_bytes: 64 * 1024,
    maximum_line_bytes: 16 * 1024 * 1024,
};

/// One model's share of a session's recent spend, by token type.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelTokenUsage {
    model: String,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_five_minute_tokens: u64,
    cache_write_one_hour_tokens: u64,
}

impl ModelTokenUsage {
    fn named(model: &str) -> Self {
        Self {
            model: model.to_string(),
            ..Self::default()
        }
    }

    fn add(&mut self, usage: &TokenUsage) {
        let (five_minute, one_hour) = usage.cache_writes();
        self.input_tokens += usage.input.unwrap_or_default();
        self.output_tokens += usage.output.unwrap_or_default();
        self.cache_read_tokens += usage.cache_read.unwrap_or_default();
        self.cache_write_five_minute_tokens += five_minute;
        self.cache_write_one_hour_tokens += one_hour;
    }
}

/// What a session spent lately, split by who spent it: the session's own
/// replies, and each subagent's - so usage pacing can hold back one subagent
/// without counting it twice in the session's share.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionTokenUsage {
    own: Vec<ModelTokenUsage>,
    subagents: Vec<SubagentTokenUsage>,
}

/// One subagent's recent spend, under the id the agent's hooks name it by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubagentTokenUsage {
    id: String,
    /// The task it was given, as its spawn described it, when recorded.
    description: Option<String>,
    /// When its transcript was last written (milliseconds since the epoch) -
    /// how recently it worked.
    written_at: u64,
    usage: Vec<ModelTokenUsage>,
}

/// The tokens `conversation_id`'s session - and every subagent it ran - spent
/// since `since` (milliseconds since the epoch), one entry per model, the
/// session's own apart from each subagent's. Empty for an agent that keeps no
/// readable log, or a session with no reply yet. Off the UI thread: it reads
/// files.
#[tauri::command]
pub(crate) async fn session_token_usage(
    command: AgentCommand,
    conversation_id: Option<Identifier>,
    since: EpochMilliseconds,
) -> Result<SessionTokenUsage, String> {
    off_worker(move || {
        let conversation_id = conversation_id.as_ref().map(Identifier::as_str);
        Ok(claude_session_log(command.as_str(), conversation_id)
            .map_or_default(|log| session_usage(&log, since.milliseconds())))
    })
    .await
}

/// Every reply the session's transcripts logged since `since`, each counted
/// once, summed per model - its own transcript, then each subagent's that was
/// written in the window.
fn session_usage(log: &Path, since: u64) -> SessionTokenUsage {
    let own_transcript = is_written_since(log, since).then(|| log.to_path_buf());
    let written: Vec<(String, Option<u64>, PathBuf)> = subagent_transcripts(log)
        .into_iter()
        .filter_map(|(id, transcript)| {
            let written_at = modified_milliseconds(&transcript);
            let is_older = written_at.is_some_and(|written_at| written_at < since);
            (!is_older).then_some((id, written_at, transcript))
        })
        .collect();
    // The transcripts are read side by side and tallied one after another: which
    // of two transcripts a repeated reply counts for depends on the order.
    let transcripts: Vec<&Path> = own_transcript
        .as_deref()
        .into_iter()
        .chain(
            written
                .iter()
                .map(|(_, _, transcript)| transcript.as_path()),
        )
        .collect();
    // Each is tallied as its turn comes and its replies dropped there, so only
    // the tally's keys and one transcript's replies per worker are held.
    let mut tally = Tally::default();
    let mut usages = map_then_in_order(
        &transcripts,
        |transcript| transcript_replies(transcript, since),
        |replies| tally.count(replies),
    )
    .into_iter();

    let own = if own_transcript.is_some() {
        usages.next().unwrap_or_default()
    } else {
        Vec::new()
    };
    let subagents = written
        .into_iter()
        .zip(usages)
        .filter_map(|((id, written_at, transcript), usage)| {
            (!usage.is_empty()).then(|| SubagentTokenUsage {
                description: subagent_description(&transcript),
                written_at: written_at.unwrap_or(since),
                id,
                usage,
            })
        })
        .collect();
    SessionTokenUsage { own, subagents }
}

/// Each subagent transcript in the folder named after the session's, with the
/// subagent id its name carries (`agent-<id>.jsonl`). A session that never ran
/// a subagent has no folder for them.
fn subagent_transcripts(log: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(log.with_extension("").join(SUBAGENTS_DIRECTORY)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == TRANSCRIPT_EXTENSION)
        })
        .filter_map(|path| {
            let stem = path.file_stem()?.to_str()?;
            let id = stem.strip_prefix(SUBAGENT_TRANSCRIPT_PREFIX)?.to_string();
            Some((id, path))
        })
        .collect()
}

/// The model a session's subagent `subagent_id` last replied with, read off
/// its transcript beside the session's `log` - `None` before its first reply.
/// `log` may also be the subagent's own transcript.
pub(crate) fn subagent_model(log: &Path, subagent_id: &str) -> Option<String> {
    let transcript_name =
        format!("{SUBAGENT_TRANSCRIPT_PREFIX}{subagent_id}.{TRANSCRIPT_EXTENSION}");
    let is_own_transcript = log
        .file_name()
        .is_some_and(|name| name.to_string_lossy() == transcript_name);
    let transcript = if is_own_transcript {
        log.to_path_buf()
    } else {
        log.with_extension("")
            .join(SUBAGENTS_DIRECTORY)
            .join(transcript_name)
    };
    newest_reply_model(File::open(transcript).ok()?, READ_LIMITS)
}

/// The model of a transcript's newest reply. The read runs backwards and stops
/// at that reply, so it costs the transcript's tail, never the whole file.
fn newest_reply_model(reader: impl Read + Seek, limits: ReadLimits) -> Option<String> {
    ReverseLines::new(reader, limits)
        .ok()?
        .filter_map(|text| serde_json::from_str::<LogLine>(&text).ok())
        .find_map(Reply::from_line)
        .map(|reply| reply.model)
}

/// What the subagent was asked to do, from the metadata Claude keeps beside
/// its transcript (`agent-<id>.meta.json`): the spawn's description, else its
/// agent type.
fn subagent_description(transcript: &Path) -> Option<String> {
    let meta: SubagentMeta = read_as(&transcript.with_extension(SUBAGENT_META_EXTENSION))?;
    meta.description.or(meta.agent_type)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubagentMeta {
    #[serde(default, deserialize_with = "known_or_none")]
    description: Option<String>,
    #[serde(default, deserialize_with = "known_or_none")]
    agent_type: Option<String>,
}

/// Whether a transcript may hold an entry from `since` on. One whose write time
/// can't be read is read anyway, so a measurement is never lost to it.
fn is_written_since(transcript: &Path, since: u64) -> bool {
    modified_milliseconds(transcript).is_none_or(|modified| modified >= since)
}

/// The replies one transcript logged since `since`; none for a transcript gone
/// between listing and opening.
fn transcript_replies(transcript: &Path, since: u64) -> Vec<Reply> {
    File::open(transcript).map_or_default(|file| replies_since(file, since, READ_LIMITS))
}

/// Counts replies once however many lines repeat them - across transcripts
/// too. Fed newest first, so the line it keeps is a reply's last, the one with
/// its final output count.
#[derive(Debug, Default)]
struct Tally {
    counted: HashSet<(String, String)>,
}

impl Tally {
    /// The replies not counted before, summed per model.
    fn count(&mut self, replies: Vec<Reply>) -> Vec<ModelTokenUsage> {
        let mut by_model = BTreeMap::<String, ModelTokenUsage>::new();
        for reply in replies {
            let is_repeat = reply
                .identity
                .is_some_and(|identity| !self.counted.insert(identity));
            if is_repeat {
                continue;
            }
            by_model
                .entry(reply.model)
                .or_insert_with_key(|model| ModelTokenUsage::named(model))
                .add(&reply.usage);
        }
        by_model.into_values().collect()
    }
}

/// One reply's usage, as one transcript line records it.
#[derive(Debug)]
struct Reply {
    /// Its message id and request id - every line of the same reply repeats
    /// both. `None` when either is missing, and then the line counts as is.
    identity: Option<(String, String)>,
    model: String,
    usage: TokenUsage,
}

impl Reply {
    /// The reply a log line records, unless it records none or Claude wrote it
    /// itself.
    fn from_line(line: LogLine) -> Option<Self> {
        let message = line.message?;
        let usage = message.usage?;
        let model = message.model.filter(|model| model != SYNTHETIC_MODEL)?;
        Some(Self {
            identity: message.id.zip(line.request_id),
            model,
            usage,
        })
    }
}

/// The replies one transcript logged since `since`, newest first. The read
/// runs backwards and stops at the first entry written before `since`.
fn replies_since(reader: impl Read + Seek, since: u64, limits: ReadLimits) -> Vec<Reply> {
    let Ok(lines) = ReverseLines::new(reader, limits) else {
        return Vec::new();
    };
    let mut replies = Vec::new();
    for text in lines {
        // A line still being written, or one that isn't a log entry, records
        // no reply and says nothing about where the window starts.
        let Ok(line) = serde_json::from_str::<LogLine>(&text) else {
            continue;
        };
        let written_at = line.timestamp.as_deref().and_then(timestamp_milliseconds);
        if written_at.is_some_and(|written_at| written_at < since) {
            break;
        }
        replies.extend(Reply::from_line(line));
    }
    replies
}

#[cfg(test)]
mod tests;
