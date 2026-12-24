//! Filesystem watches for an open project, feeding the Change Feed and the
//! live panels.
//!
//! - `registry` / `arm`: per-window, per-project watch state, armed and
//!   released as windows open and close projects
//! - `events` / `change`: turn a raw notify event into a Change Feed entry
//!   (kind, line delta, summary)
//! - `feed`: the feed's commands - watch status, session-baseline diffs,
//!   previews and ignore checks
//! - `ignore`: which paths the feed skips (build output, gitignore, git
//!   check-ignore)
//! - `git_state`: HEAD and config changes, coalesced into one event
//! - `languages`: tells the frontend when a project's language census may
//!   have changed
//! - `mcp`: restarts sessions when a project's declared MCP servers change
//! - `directories`: directory-listing watches behind the file browser

mod registry;
pub(crate) use registry::release_watches_under;
pub(crate) mod arm;
mod change;
pub(crate) mod directories;
mod events;
pub(crate) mod feed;
mod git_state;
mod ignore;
pub(crate) mod languages;
mod mcp;
#[cfg(test)]
mod tests;

use registry::WatcherState;
use std::sync::atomic::AtomicU64;
use std::time::Duration;
use tauri::AppHandle;
use tauri::Manager;

static CHANGE_EVENT_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// How long after one event for a path its next one is dropped: editors emit a
/// burst of events per save.
const SAVE_BURST_DEBOUNCE: Duration = Duration::from_millis(150);

pub(crate) fn init(app: &AppHandle) {
    app.manage(WatcherState::default());
}
