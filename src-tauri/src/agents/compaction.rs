//! The window Claude Code compacts its own context at, in tokens. Read only -
//! PADE never edits it, it just has to know when Claude compacts earlier than a
//! handoff would matter.
//!
//! The user's own number (`autoCompactWindow` in `~/.claude/settings.json`) wins.
//! Without one Claude uses the window its server tuned per model, which it caches
//! in `~/.claude.json` under a feature flag; the smallest of those stands in.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::util::off_worker_or_default;

/// Claude Code's own user settings, where the user's window is saved.
const CLAUDE_SETTINGS_FILE: &str = "settings.json";
/// Claude's global state file, beside its settings directory.
const CLAUDE_STATE_FILE: &str = ".claude.json";
/// The settings key holding the user's compaction window, in tokens.
const AUTO_COMPACT_WINDOW_KEY: &str = "autoCompactWindow";
/// Where Claude caches its feature flags, and the flag that tunes each model's
/// compaction window (a `windows` table of model name to tokens).
const CACHED_FLAGS_KEY: &str = "cachedFeatureFlags";
const TUNED_WINDOWS_FLAG: &str = "tengu_glimmering_blanket";
const TUNED_WINDOWS_KEY: &str = "windows";

fn read_json(path: &Path) -> Option<Value> {
    crate::util::read_jsonc(path)
}

fn state_file() -> Option<PathBuf> {
    Some(
        crate::agents::claude_directory()?
            .parent()?
            .join(CLAUDE_STATE_FILE),
    )
}

/// The smallest window Claude's server tuned for any model.
fn tuned_window() -> Option<u64> {
    let state = read_json(&state_file()?)?;
    state
        .get(CACHED_FLAGS_KEY)?
        .get(TUNED_WINDOWS_FLAG)?
        .get(TUNED_WINDOWS_KEY)?
        .as_object()?
        .values()
        .filter_map(Value::as_u64)
        .min()
}

/// The user's own window, a number in the settings file (`"auto"` is not one).
fn chosen_window() -> Option<u64> {
    let path = crate::agents::claude_directory()?.join(CLAUDE_SETTINGS_FILE);
    read_json(&path)?.get(AUTO_COMPACT_WINDOW_KEY)?.as_u64()
}

/// The compaction window in tokens, or `None` when neither the user nor Claude's
/// server set one. Off the UI thread: it reads files.
#[tauri::command]
pub(crate) async fn claude_auto_compact_window() -> Option<u64> {
    off_worker_or_default(|| chosen_window().or_else(tuned_window)).await
}
