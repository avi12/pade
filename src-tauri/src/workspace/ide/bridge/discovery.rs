//! The discovery file an editor reads to find the bridge: one per published
//! project, `<PADE data>/ide-bridge/<instance key>.json`, naming the pipe, its
//! token and the session a change request goes to. Editors read every file in
//! the folder and match on `projectRoot`, so the name only has to be stable for
//! PADE's own overwrite and cleanup.
//!
//! The token is written here and nowhere else: the folder inherits the user
//! profile's access rules.

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// PADE's data folder holds every discovery file under this name.
const BRIDGE_DIRECTORY: &str = "ide-bridge";
const FILE_EXTENSION: &str = "json";

/// The agent session a published project's change requests go to.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublishedSession {
    /// PADE's session id (`AgentSession.id`).
    pub(crate) id: String,
    /// PADE's agent id (`agents::ID_*`).
    pub(crate) agent: String,
    /// The id the agent itself resumes the conversation by, when known.
    pub(crate) conversation_id: Option<String>,
}

/// One discovery file. Its shape is a contract with the editors.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeFile {
    pub(crate) protocol_version: u32,
    /// The project folder exactly as the editor was given it.
    pub(crate) project_root: String,
    pub(crate) endpoint: String,
    pub(crate) token: String,
    /// The PADE process that listens; a dead one makes the file stale.
    pub(crate) process_id: u32,
    pub(crate) session: PublishedSession,
    /// Milliseconds since the epoch of this write.
    pub(crate) updated_at: u64,
}

/// The folder every discovery file lives in.
pub(crate) fn bridge_directory() -> Option<PathBuf> {
    Some(crate::util::pade_data_directory()?.join(BRIDGE_DIRECTORY))
}

/// The discovery file of `project` in `directory`.
pub(crate) fn file_for(directory: &Path, project: &str) -> PathBuf {
    let key = crate::util::instance_key(Path::new(project));
    directory.join(format!("{key}.{FILE_EXTENSION}"))
}

/// Write `file` to `path` atomically, creating the folder when missing.
pub(crate) fn write(path: &Path, file: &BridgeFile) -> io::Result<()> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)?;
    }
    crate::util::write_json_atomically(path, file)
}

/// The file at `path`, `None` when it is missing or not a discovery file.
pub(crate) fn read(path: &Path) -> Option<BridgeFile> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Delete `path` only while it is still `process_id`'s: another PADE may have
/// published the project since.
pub(crate) fn remove_if_owned(path: &Path, process_id: u32) {
    let is_ours = read(path).is_some_and(|file| file.process_id == process_id);
    if !is_ours {
        return;
    }
    if let Err(error) = std::fs::remove_file(path) {
        eprintln!("[ide-bridge] could not remove {}: {error}", path.display());
    }
}

/// Delete every discovery file in `directory` whose writer is not live by
/// `is_live` - what a crashed PADE left behind.
pub(crate) fn sweep(directory: &Path, is_live: impl Fn(u32) -> bool) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        let is_discovery_file = path
            .extension()
            .is_some_and(|extension| extension == FILE_EXTENSION);
        if !is_discovery_file {
            continue;
        }
        let Some(file) = read(&path) else {
            continue;
        };
        if !is_live(file.process_id) {
            remove_if_owned(&path, file.process_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::workspace::ide::bridge::discovery::*;

    const OUR_PROCESS_ID: u32 = 7;
    const OTHER_PROCESS_ID: u32 = 8;
    const PROJECT: &str = r"C:\repositories\avi\pade";
    const SAMPLE_PROCESS_ID: u32 = 33_200;
    const SAMPLE_UPDATED_AT: u64 = 1_794_300_102_495;

    fn scratch(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("pade-ide-bridge-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        directory
    }

    fn file(process_id: u32) -> BridgeFile {
        BridgeFile {
            protocol_version: 1,
            project_root: PROJECT.into(),
            endpoint: r"\\.\pipe\pade-ide-bridge-4d9d378c35b9499685d347f54efffcda".into(),
            token: "d5bf6f1358c4495695e08c8a451dd9db".into(),
            process_id,
            session: PublishedSession {
                id: "session-1794300102495-3".into(),
                agent: "claude".into(),
                conversation_id: Some("c71f16c2-a999-45a6-8b22-48e0ca0379a2".into()),
            },
            updated_at: SAMPLE_UPDATED_AT,
        }
    }

    #[test]
    fn the_file_keeps_its_frozen_shape() {
        let json = serde_json::to_value(file(SAMPLE_PROCESS_ID)).expect("serializable");
        assert_eq!(
            json,
            serde_json::json!({
                "protocolVersion": 1,
                "projectRoot": "C:\\repositories\\avi\\pade",
                "endpoint": "\\\\.\\pipe\\pade-ide-bridge-4d9d378c35b9499685d347f54efffcda",
                "token": "d5bf6f1358c4495695e08c8a451dd9db",
                "processId": 33200,
                "session": {
                    "id": "session-1794300102495-3",
                    "agent": "claude",
                    "conversationId": "c71f16c2-a999-45a6-8b22-48e0ca0379a2"
                },
                "updatedAt": 1_794_300_102_495_u64
            })
        );
        let mut unknown = file(SAMPLE_PROCESS_ID);
        unknown.session.conversation_id = None;
        let json = serde_json::to_value(unknown).expect("serializable");
        assert_eq!(json["session"]["conversationId"], serde_json::Value::Null);
    }

    #[test]
    fn a_written_file_reads_back_and_names_its_project() {
        let directory = scratch("round-trip");
        let path = file_for(&directory, PROJECT);
        assert_eq!(path, file_for(&directory, &PROJECT.to_lowercase()));
        write(&path, &file(OUR_PROCESS_ID)).expect("written");
        assert_eq!(read(&path), Some(file(OUR_PROCESS_ID)));
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn another_processs_file_is_never_removed() {
        let directory = scratch("owned");
        let path = file_for(&directory, PROJECT);
        write(&path, &file(OTHER_PROCESS_ID)).expect("written");
        remove_if_owned(&path, OUR_PROCESS_ID);
        assert!(path.exists(), "the other process's file stays");
        remove_if_owned(&path, OTHER_PROCESS_ID);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn the_sweep_removes_only_files_of_dead_writers() {
        let directory = scratch("sweep");
        let live = file_for(&directory, PROJECT);
        let dead = file_for(&directory, r"C:\repositories\avi\other");
        write(&live, &file(OUR_PROCESS_ID)).expect("written");
        write(&dead, &file(OTHER_PROCESS_ID)).expect("written");
        sweep(&directory, |process_id| process_id == OUR_PROCESS_ID);
        assert!(live.exists());
        assert!(!dead.exists());
        let _ = std::fs::remove_dir_all(&directory);
    }
}
