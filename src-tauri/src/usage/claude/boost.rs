//! A limited-time usage boost ("2x usage until Jan 3") Claude's server announces.
//!
//! The usage endpoint does not carry it: Claude Code receives it as one of its
//! feature flags and caches those in its profile, `~/.claude.json`, so it is
//! read from there. The frontend decides whether it is live and which window
//! it covers.

use crate::usage::claude::ClaudeProfile;
use crate::util::lenient;
use serde::{Deserialize, Serialize};

/// The flags Claude Code cached, as far as the boost is concerned.
#[derive(Deserialize)]
pub(super) struct CachedFlags {
    /// The flag the server names the running boost under.
    #[serde(default, deserialize_with = "lenient::object")]
    tengu_goofy_hippo: Option<UsageBoost>,
}

/// A usage boost: the span it runs over, as the server states it, and the mark
/// the server shows for it.
#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(in crate::usage) struct UsageBoost {
    /// When it starts, ISO-8601.
    from: String,
    /// When it ends, ISO-8601.
    to: String,
    /// The mark for a window it covers to the end (`2x`).
    label: String,
    /// The mark for a window that outlasts it (`Up to 2x`).
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    partial_label: Option<String>,
}

/// The boost the server last announced to Claude Code, live or not.
pub(in crate::usage) fn usage_boost(profile: &ClaudeProfile) -> Option<UsageBoost> {
    profile
        .cached_feature_flags
        .as_ref()?
        .tengu_goofy_hippo
        .clone()
}
