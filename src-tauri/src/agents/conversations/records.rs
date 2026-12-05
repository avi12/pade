//! The lines of the agents' own logs, as far as a conversation list reads them.

use serde::Deserialize;

use crate::util::lenient::{known_or_none, Lenient};

/// One line of a Claude transcript.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(in crate::agents) struct TranscriptRecord {
    #[serde(rename = "type", deserialize_with = "known_or_none")]
    pub(in crate::agents) kind: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) custom_title: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) ai_title: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) entrypoint: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(in crate::agents) timestamp: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(in crate::agents) is_sidechain: Option<bool>,
    /// With the two below, the flags Claude sets on a user record it wrote
    /// itself - an expanded skill or slash command, an image's source note, a
    /// classifier notice, the summary a compaction carries over.
    #[serde(deserialize_with = "known_or_none")]
    is_meta: Option<bool>,
    #[serde(deserialize_with = "known_or_none")]
    is_compact_summary: Option<bool>,
    #[serde(deserialize_with = "known_or_none")]
    is_visible_in_transcript_only: Option<bool>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) message: Option<RecordMessage>,
}

impl TranscriptRecord {
    /// Whether Claude flagged the record as its own writing.
    pub(super) fn is_flagged_synthetic(&self) -> bool {
        [
            self.is_meta,
            self.is_compact_summary,
            self.is_visible_in_transcript_only,
        ]
        .contains(&Some(true))
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct RecordMessage {
    #[serde(default, deserialize_with = "known_or_none")]
    pub(super) content: Option<MessageContent>,
}

/// A message's content: plain text, or a list of typed parts.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(super) enum MessageContent {
    Text(String),
    Parts(Vec<Lenient<ContentPart>>),
}

#[derive(Debug, Deserialize)]
pub(super) struct ContentPart {
    #[serde(rename = "type", default, deserialize_with = "known_or_none")]
    pub(super) kind: Option<String>,
    #[serde(default, deserialize_with = "known_or_none")]
    pub(super) text: Option<String>,
}

/// One line of Codex's `session_index.jsonl`.
#[derive(Debug, Deserialize)]
pub(super) struct ThreadNameRecord {
    pub(super) id: String,
    pub(super) thread_name: String,
}
