//! The shapes PADE reads out of Claude Code's own files: its user settings and
//! the transcript lines that name an effort or an Ultracode change.

use serde::Deserialize;
use std::collections::HashMap;

use crate::util::lenient::{known_or_none, Lenient};

/// What `~/.claude/settings.json` says about models and effort. Read only:
/// restoring a default rewrites the whole file, unknown keys and all.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct ClaudeSettings {
    #[serde(deserialize_with = "known_or_none")]
    pub(super) model: Option<String>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) model_settings: Option<HashMap<String, Lenient<ModelSettings>>>,
    #[serde(deserialize_with = "known_or_none")]
    pub(super) effort_level: Option<String>,
}

/// One model's own entry in the settings.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ModelSettings {
    #[serde(default, deserialize_with = "known_or_none")]
    pub(super) effort_level: Option<String>,
}

impl ClaudeSettings {
    /// The level saved for exactly `model`.
    pub(super) fn own_level(&self, model: &str) -> Option<&str> {
        match self.model_settings.as_ref()?.get(model)? {
            Lenient::Known(settings) => settings.effort_level.as_deref(),
            Lenient::Other(_) => None,
        }
    }
}

/// A transcript line holding a local command's output.
#[derive(Debug, Deserialize)]
pub(super) struct OutputEntry {
    pub(super) message: OutputMessage,
    pub(super) timestamp: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct OutputMessage {
    pub(super) content: String,
}

/// A transcript line carrying an attachment.
#[derive(Debug, Deserialize)]
pub(super) struct AttachmentEntry {
    pub(super) attachment: Attachment,
}

#[derive(Debug, Deserialize)]
pub(super) struct Attachment {
    #[serde(rename = "type")]
    pub(super) kind: String,
}
