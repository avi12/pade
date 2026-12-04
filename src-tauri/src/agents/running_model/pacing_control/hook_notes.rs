//! What a session's pacing hook notes for PADE beside its control file: when
//! it last answered a call while the session was being stopped, and when it
//! last refused a subagent spawn. Each note is an epoch-ms stamp in its own
//! file, written by the hook and read by the app.

use std::path::PathBuf;

use crate::agents::running_model::is_plain_id;
use crate::agents::running_model::pacing_control::control_file;
use crate::util::now_milliseconds;
use crate::util::validated::Identifier;

/// One kind of note the hook leaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HookNote {
    /// The hook answered a call while the session was being stopped - how
    /// PADE tells a hook that takes the stop from a session that predates it,
    /// or one that hasn't called a tool since.
    StopSeen,
    /// The hook refused a subagent spawn - an agent may end its turn over
    /// one, and PADE then tells it to carry on.
    SpawnRefused,
}

impl HookNote {
    const fn extension(self) -> &'static str {
        match self {
            Self::StopSeen => "stop-seen",
            Self::SpawnRefused => "spawn-refused",
        }
    }

    fn file(self, conversation_id: &str) -> Option<PathBuf> {
        Some(control_file(conversation_id)?.with_extension(self.extension()))
    }

    /// Best-effort: a missed stamp only costs PADE the cue it gives.
    pub(super) fn stamp(self, conversation_id: &str) {
        let Some(path) = self.file(conversation_id) else {
            return;
        };
        if let Err(error) = std::fs::write(path, now_milliseconds().to_string()) {
            eprintln!(
                "pade: could not leave the hook's {} note: {error}",
                self.extension()
            );
        }
    }

    pub(super) fn forget(self, conversation_id: &str) {
        let Some(path) = self.file(conversation_id) else {
            return;
        };
        if let Err(error) = std::fs::remove_file(path) {
            let is_unexpected_error = error.kind() != std::io::ErrorKind::NotFound;
            if is_unexpected_error {
                eprintln!(
                    "pade: could not clear the hook's {} note: {error}",
                    self.extension()
                );
            }
        }
    }

    /// When the note was last left (epoch ms), off the UI thread: it reads a file.
    async fn read(self, conversation_id: Identifier) -> Option<u64> {
        if !is_plain_id(conversation_id.as_str()) {
            return None;
        }
        tauri::async_runtime::spawn_blocking(move || {
            std::fs::read_to_string(self.file(conversation_id.as_str())?)
                .ok()?
                .trim()
                .parse()
                .ok()
        })
        .await
        .ok()
        .flatten()
    }
}

/// When the session's hook last answered a call while it was being stopped
/// (epoch ms), or `None` when it hasn't since the stop was written - usage
/// pacing's cue to stop the session through its terminal instead.
#[tauri::command]
pub(crate) async fn agent_pacing_stop_seen(conversation_id: Identifier) -> Option<u64> {
    HookNote::StopSeen.read(conversation_id).await
}

/// When the session's hook last refused a subagent spawn (epoch ms), or
/// `None` when it never has - usage pacing's cue to tell an agent that ended
/// its turn over the refusal to carry on.
#[tauri::command]
pub(crate) async fn agent_pacing_spawn_refused(conversation_id: Identifier) -> Option<u64> {
    HookNote::SpawnRefused.read(conversation_id).await
}
