//! What a session's pacing hook notes for PADE beside its control file: when
//! it last refused a subagent spawn, as an epoch-ms stamp in a file of its own,
//! written by the hook and read by the app.

use crate::util::off_worker_or_default;
use std::path::PathBuf;

use crate::agents::running_model::is_plain_id;
use crate::agents::running_model::pacing_control::control_file;
use crate::util::now_milliseconds;
use crate::util::validated::Identifier;

/// One kind of note the hook leaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HookNote {
    /// The hook refused a subagent spawn - an agent may end its turn over
    /// one, and PADE then tells it to carry on.
    SpawnRefused,
}

impl HookNote {
    const fn extension(self) -> &'static str {
        match self {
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
        let stamp = now_milliseconds().to_string();
        if let Err(error) = crate::util::write_atomically(&path, stamp.as_bytes()) {
            eprintln!(
                "pade: could not leave the hook's {} note: {error}",
                self.extension()
            );
        }
    }

    /// When the note was last left (epoch ms), off the UI thread: it reads a file.
    async fn read(self, conversation_id: Identifier) -> Option<u64> {
        if !is_plain_id(conversation_id.as_str()) {
            return None;
        }
        off_worker_or_default(move || {
            std::fs::read_to_string(self.file(conversation_id.as_str())?)
                .ok()?
                .trim()
                .parse()
                .ok()
        })
        .await
    }
}

/// When the session's hook last refused a subagent spawn (epoch ms), or
/// `None` when it never has - usage pacing's cue to tell an agent that ended
/// its turn over the refusal to carry on.
#[tauri::command]
pub(crate) async fn agent_pacing_spawn_refused(conversation_id: Identifier) -> Option<u64> {
    HookNote::SpawnRefused.read(conversation_id).await
}
