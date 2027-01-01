//! What Claude Code's `/buddy` pet says, read as data rather than off the
//! terminal. Every Claude session PADE launches loads a small plugin of PADE's
//! (`buddy/plugin`) that writes the pet's speech to one file per conversation
//! while its bubble is up, and `null` once it is gone; this module installs
//! that plugin, points the launch at it, and tells the windows when a line
//! changes.

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

use crate::agents::ID_CLAUDE;
use crate::util::off_worker_or_default;
use crate::util::validated::Identifier;

/// Tells every window a session's pet started or stopped speaking.
const SPEECH_EVENT: &str = "agent-buddy://speech";
/// Where Claude loads plugin folders from that no flag can name.
const PLUGIN_DIRECTORIES_VARIABLE: &str = "CLAUDE_CODE_PLUGIN_DIRS";
/// The speech folder, as the plugin reads it.
const SPEECH_DIRECTORY_VARIABLE: &str = "PADE_BUDDY_SPEECH";
const BUDDY_DIRECTORY_NAME: &str = "buddy";
const PLUGIN_DIRECTORY_NAME: &str = "plugin";
const SPEECH_DIRECTORY_NAME: &str = "speech";
const SPEECH_FILE_EXTENSION: &str = "json";

/// The plugin's files, each at its path inside the plugin folder.
const PLUGIN_FILES: [(&str, &str); 3] = [
    (
        ".claude-plugin/plugin.json",
        include_str!("buddy/plugin/.claude-plugin/plugin.json"),
    ),
    (
        "hooks/hooks.json",
        include_str!("buddy/plugin/hooks/hooks.json"),
    ),
    (
        "hooks/register.js",
        include_str!(concat!(env!("OUT_DIR"), "/buddy-plugin-register.js")),
    ),
];
/// Files earlier versions installed that the plugin no longer has.
const RETIRED_PLUGIN_FILES: [&str; 1] = ["hooks/register.ts"];

/// One speech file, as the plugin writes it.
#[derive(Debug, Deserialize)]
struct SpeechFile {
    line: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeechChanged {
    conversation_id: String,
    line: Option<String>,
}

/// Keeps the watch alive for the app's lifetime; dropping it ends the watch.
struct SpeechWatch {
    _watcher: Mutex<RecommendedWatcher>,
}

fn buddy_directory() -> Option<PathBuf> {
    Some(crate::util::pade_data_directory()?.join(BUDDY_DIRECTORY_NAME))
}

fn plugin_directory() -> Option<PathBuf> {
    Some(buddy_directory()?.join(PLUGIN_DIRECTORY_NAME))
}

fn speech_directory() -> Option<PathBuf> {
    Some(buddy_directory()?.join(SPEECH_DIRECTORY_NAME))
}

fn speech_file(conversation_id: &str) -> Option<PathBuf> {
    Some(speech_directory()?.join(format!("{conversation_id}.{SPEECH_FILE_EXTENSION}")))
}

/// Write the plugin's files where Claude loads them from. A file already
/// holding the same text is left alone: Claude reloads a plugin whose folder
/// changes, in every running session.
fn install_plugin(directory: &Path) -> std::io::Result<()> {
    for (relative, text) in PLUGIN_FILES {
        crate::util::write_if_stale(&directory.join(relative), text)?;
    }
    for relative in RETIRED_PLUGIN_FILES {
        match std::fs::remove_file(directory.join(relative)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// Install the plugin, clear speech left by sessions that are gone, and watch
/// for new lines. Best-effort: without it the pet speaks only in the terminal.
pub(crate) fn init(app: &AppHandle) {
    let (Some(plugin), Some(speech)) = (plugin_directory(), speech_directory()) else {
        return;
    };
    if let Err(error) = install_plugin(&plugin) {
        eprintln!("pade: the buddy plugin could not be installed: {error}");
        return;
    }
    // A line written before this start belongs to a bubble long gone.
    let _ = std::fs::remove_dir_all(&speech);
    if let Err(error) = std::fs::create_dir_all(&speech) {
        eprintln!("pade: no buddy speech directory: {error}");
        return;
    }

    let emitter = app.clone();
    let watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else { return };
        for path in &event.paths {
            if let Some(changed) = speech_changed(path) {
                let _ = emitter.emit(SPEECH_EVENT, changed);
            }
        }
    });
    let Ok(mut watcher) = watcher else {
        return;
    };
    if watcher.watch(&speech, RecursiveMode::NonRecursive).is_err() {
        return;
    }
    app.manage(SpeechWatch {
        _watcher: Mutex::new(watcher),
    });
}

fn speech_changed(path: &Path) -> Option<SpeechChanged> {
    let is_speech = path
        .extension()
        .is_some_and(|extension| extension == SPEECH_FILE_EXTENSION);
    if !is_speech {
        return None;
    }
    let conversation_id = path.file_stem()?.to_str()?.to_string();
    Some(SpeechChanged {
        line: read_line(path),
        conversation_id,
    })
}

fn read_line(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<SpeechFile>(&text).ok()?.line
}

/// The environment that has a Claude launch load PADE's plugin, joined to any
/// plugin folders the person names themselves (in the launch's own
/// `base` environment, else the app's). Nothing for any other program.
pub(crate) fn launch_environment(
    program: &str,
    base: &[(String, String)],
) -> Vec<(String, String)> {
    let existing = base
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(PLUGIN_DIRECTORIES_VARIABLE))
        .map(|(_, value)| OsString::from(value))
        .or_else(|| std::env::var_os(PLUGIN_DIRECTORIES_VARIABLE));
    environment(program, existing)
}

fn environment(program: &str, existing: Option<OsString>) -> Vec<(String, String)> {
    let is_claude = program == ID_CLAUDE;
    let (true, Some(plugin), Some(speech)) = (is_claude, plugin_directory(), speech_directory())
    else {
        return Vec::new();
    };
    let mut folders: Vec<PathBuf> = existing
        .iter()
        .flat_map(std::env::split_paths)
        .filter(|folder| *folder != plugin)
        .collect();
    folders.push(plugin);
    let Some(joined) = std::env::join_paths(folders)
        .ok()
        .and_then(|joined| joined.into_string().ok())
    else {
        return Vec::new();
    };
    vec![
        (PLUGIN_DIRECTORIES_VARIABLE.to_string(), joined),
        (
            SPEECH_DIRECTORY_VARIABLE.to_string(),
            speech.to_string_lossy().into_owned(),
        ),
    ]
}

/// What the session's pet is saying now, or null while it says nothing. Off
/// the UI thread: it reads a file.
#[tauri::command]
pub(crate) async fn agent_buddy_speech(conversation_id: Identifier) -> Option<String> {
    off_worker_or_default(move || read_line(&speech_file(conversation_id.as_str())?)).await
}

#[cfg(test)]
mod tests {
    use crate::agents::buddy::{
        environment, plugin_directory, speech_changed, PLUGIN_DIRECTORIES_VARIABLE,
    };
    use crate::agents::ID_CLAUDE;
    use std::path::PathBuf;

    #[test]
    fn reads_a_line_and_silence() {
        let folder = std::env::temp_dir().join(format!("pade-buddy-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let speaking = folder.join("a.json");
        std::fs::write(&speaking, r#"{"line":"*sniffs* Hello"}"#).unwrap();
        let silent = folder.join("b.json");
        std::fs::write(&silent, r#"{"line":null}"#).unwrap();

        let changed = speech_changed(&speaking).unwrap();
        assert_eq!(changed.conversation_id, "a");
        assert_eq!(changed.line.as_deref(), Some("*sniffs* Hello"));
        assert_eq!(speech_changed(&silent).unwrap().line, None);
        assert!(speech_changed(&folder.join("c.tmp")).is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn adds_the_plugin_to_folders_already_named() {
        let Some(plugin) = plugin_directory() else {
            return;
        };
        let existing = std::env::join_paths([PathBuf::from("C:/mine")]).unwrap();
        let variables = environment(ID_CLAUDE, Some(existing));
        let folders: Vec<PathBuf> = variables
            .iter()
            .find(|(key, _)| key == PLUGIN_DIRECTORIES_VARIABLE)
            .map(|(_, value)| std::env::split_paths(value).collect())
            .unwrap();
        assert_eq!(folders, [PathBuf::from("C:/mine"), plugin]);
        assert_eq!(environment("codex", None), []);
    }
}
