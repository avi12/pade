//! Discord Rich Presence - report PADE on the user's Discord profile.
//!
//! Talks the Discord desktop client's local IPC protocol directly over its
//! per-user socket (a named pipe on Windows, a Unix domain socket elsewhere), so
//! no third-party crate is pulled in for what is a small, well-understood wire
//! format (minimize-dependencies). The whole feature is best-effort: when Discord
//! isn't running the socket simply isn't there, every op fails fast, and the UI
//! never sees more than an ignored error. `lib.rs` manages one [`DiscordState`]
//! and wires the two commands; nothing else touches the socket.
//! The frame codec and handshake live in `frame`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Mutex;
use std::thread;

use serde::Serialize;
use tauri::State;

use crate::util::validated::{check_length, checked_text, Refusal};
use crate::util::{now_milliseconds, since_unix_epoch};

mod frame;
use frame::{handshake, read_frame, write_frame, DuplexStream, Opcode};

/// PADE's **public** Discord application (client) id - the VS-Code-extension model:
/// one app registered once by the maintainer, its id shipped in the binary, so
/// every user gets "Playing PADE" with zero per-user setup (just the toggle). The
/// app owns the art assets every client references: the `pade` large image plus one
/// small image per language (see [`ART_ASSET_KEY`] and the frontend's language map).
/// Registered at <https://discord.com/developers/applications> as "PADE"; art
/// assets upload there (Rich Presence → Art Assets) under the keys above.
const APPLICATION_ID: &str = "1530345735835619390";

/// The always-present large art-asset key uploaded to the application above (the
/// PADE logo). The small overlay is a per-language key the frontend supplies; an
/// asset the app hasn't uploaded simply doesn't render, text still works.
const ART_ASSET_KEY: &str = "pade";
/// The large art asset's hover text.
const ART_ASSET_CAPTION: &str = "PADE";

/// The one presence command PADE sends - set (or, with a null activity, clear)
/// the current activity. Named once so the two payload builders agree (DRY).
const SET_ACTIVITY: &str = "SET_ACTIVITY";

/// What can go wrong talking to Discord. A real error type (not a bare `String`)
/// so `?` composes and callers could branch on it; the command boundary maps it
/// to a message the frontend ignores.
#[derive(Debug)]
enum DiscordError {
    /// No Discord IPC socket answered - the client isn't running.
    Unavailable,
    /// A frame's length is implausibly large (a corrupt/desynced pipe).
    OversizedFrame,
    /// Underlying socket I/O failed - treated as "Discord went away".
    Io(std::io::Error),
}

impl std::fmt::Display for DiscordError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DiscordError::Unavailable => formatter.write_str("Discord is not running"),
            DiscordError::OversizedFrame => formatter.write_str("Discord IPC frame too large"),
            DiscordError::Io(error) => write!(formatter, "Discord IPC error: {error}"),
        }
    }
}

impl std::error::Error for DiscordError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            DiscordError::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<std::io::Error> for DiscordError {
    fn from(error: std::io::Error) -> Self {
        DiscordError::Io(error)
    }
}

/// Tauri-managed presence handle. Discord's socket I/O is **blocking**, and a
/// synchronous Tauri command runs on the main (UI) thread - so talking to the socket
/// inline would freeze the window whenever a read stalls (Discord slow, restarting,
/// or a half-open pipe). Instead the state owns a dedicated worker thread that holds
/// the connection and applies presence updates serially off the UI thread; a command
/// only enqueues a message and returns at once. Started lazily on first use.
#[derive(Default)]
pub(crate) struct DiscordState {
    sender: Mutex<Option<Sender<Command>>>,
}

/// A presence update handed to the worker thread. Owns its strings, since it
/// outlives the command call that produced it.
enum Command {
    Set(OwnedActivity),
    Clear,
}

/// Owned counterpart of [`ActivityInput`] - the worker borrows from it per send.
#[derive(Default)]
struct OwnedActivity {
    details: Option<String>,
    state: Option<String>,
    image: Option<String>,
    caption: Option<String>,
}

impl DiscordState {
    /// Enqueue a presence update, starting the worker thread on first use. Never
    /// blocks on the socket. If the worker thread has died (it panicked), it is
    /// replaced and the update retried once.
    fn dispatch(&self, mut command: Command) -> Result<(), String> {
        let mut guard = self
            .sender
            .lock()
            .map_err(|_| "discord presence state poisoned".to_owned())?;
        if let Some(sender) = guard.as_ref() {
            match sender.send(command) {
                Ok(()) => return Ok(()),
                Err(returned) => command = returned.0,
            }
        }
        let (sender, receiver) = mpsc::channel::<Command>();
        thread::spawn(move || run_worker(receiver));
        let result = sender
            .send(command)
            .map_err(|_| "discord presence worker unavailable".to_owned());
        *guard = Some(sender);
        result
    }
}

/// The worker loop: owns the connection and applies the newest queued update,
/// off the UI thread, until every sender is dropped (app exit). Each update's result
/// is intentionally ignored - presence is best-effort.
fn run_worker(receiver: Receiver<Command>) {
    let mut presence = Presence::default();
    while let Ok(first) = receiver.recv() {
        // Each update replaces the whole presence, so while a slow socket call
        // held the worker only the newest queued one still matters.
        let command = receiver.try_iter().last().unwrap_or(first);
        let _ = match command {
            Command::Set(activity) => presence.set_activity(ActivityInput {
                details: activity.details.as_deref(),
                state: activity.state.as_deref(),
                image: activity.image.as_deref(),
                caption: activity.caption.as_deref(),
            }),
            Command::Clear => presence.clear_activity(),
        };
    }
}

#[derive(Default)]
struct Presence {
    connection: Option<Box<dyn DuplexStream>>,
    /// Unix-seconds start time sent as `timestamps.start`; set when activity first
    /// goes live, cleared on clear (or a dropped connection).
    started_at: Option<u64>,
}

impl Presence {
    /// Publish the given activity, connecting + handshaking on first use. `details`
    /// and `state` are the two optional status lines; `image`/`caption` are an
    /// optional small overlay icon (an art-asset key) and its hover text - the
    /// VS-Code-style language mark. All are omitted from the payload when `None`.
    fn set_activity(&mut self, fields: ActivityInput) -> Result<(), DiscordError> {
        self.ensure_connected()?;
        let started_at = *self
            .started_at
            .get_or_insert_with(|| since_unix_epoch().as_secs());
        let nonce = next_nonce();
        let ActivityInput {
            details,
            state,
            image,
            caption,
        } = fields;
        let payload = activity_payload(ActivityFields {
            nonce: &nonce,
            details,
            state,
            image,
            caption,
            started_at,
        });
        self.exchange(&payload)
    }

    /// Clear the activity (keeping the socket for a later re-enable) and forget the
    /// start time so the next enable starts the timer fresh. A no-op when never
    /// connected - there's nothing on Discord to clear.
    fn clear_activity(&mut self) -> Result<(), DiscordError> {
        self.started_at = None;
        if self.connection.is_none() {
            return Ok(());
        }
        let nonce = next_nonce();
        let payload = clear_payload(&nonce);
        self.exchange(&payload)
    }

    /// Guarantee a handshaken connection, reusing the stored one. A failed connect
    /// (Discord not running) surfaces as [`DiscordError::Unavailable`].
    fn ensure_connected(&mut self) -> Result<(), DiscordError> {
        if self.connection.is_some() {
            return Ok(());
        }
        let mut stream = connect().ok_or(DiscordError::Unavailable)?;
        handshake(&mut *stream)?;
        self.connection = Some(stream);
        Ok(())
    }

    /// Send one command frame and drain its reply. Any I/O failure means Discord
    /// closed the pipe (quit or restarted), so the connection and start time are
    /// dropped - the next `set_activity` reconnects cleanly.
    fn exchange(&mut self, payload: &SetActivity) -> Result<(), DiscordError> {
        let outcome = self.write_command(payload);
        if outcome.is_err() {
            self.connection = None;
            self.started_at = None;
        }
        outcome
    }

    fn write_command(&mut self, payload: &SetActivity) -> Result<(), DiscordError> {
        let stream = self.connection.as_mut().ok_or(DiscordError::Unavailable)?;
        write_frame(&mut **stream, Opcode::Frame, payload)?;
        read_frame(&mut **stream)
    }
}

/// The caller-provided activity content: two status lines and an optional small
/// overlay icon (art-asset key + hover text). Borrowed from the command's owned
/// `String`s for the length of one send.
struct ActivityInput<'a> {
    details: Option<&'a str>,
    state: Option<&'a str>,
    image: Option<&'a str>,
    caption: Option<&'a str>,
}

/// The activity content plus the shared framing inputs, passed as one struct
/// rather than a fistful of positional args.
struct ActivityFields<'a> {
    nonce: &'a str,
    details: Option<&'a str>,
    state: Option<&'a str>,
    image: Option<&'a str>,
    caption: Option<&'a str>,
    started_at: u64,
}

/// The one command PADE sends: set the activity, or clear it with `None`.
#[derive(Serialize)]
struct SetActivity<'a> {
    #[serde(rename = "cmd")]
    command: &'static str,
    nonce: &'a str,
    args: SetActivityArgs<'a>,
}

/// Whose activity it is (this process) and what it shows; `None` serializes as
/// the null activity that clears presence.
#[derive(Serialize)]
struct SetActivityArgs<'a> {
    pid: u32,
    activity: Option<Activity<'a>>,
}

/// A live activity: two optional status lines, the art assets and the start time.
#[derive(Serialize)]
struct Activity<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<&'a str>,
    assets: Assets<'a>,
    timestamps: Timestamps,
}

/// The PADE large image with its caption, and the optional small overlay.
#[derive(Serialize)]
struct Assets<'a> {
    large_image: &'static str,
    large_text: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    small_image: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    small_text: Option<&'a str>,
}

/// When the run started, in Unix seconds.
#[derive(Serialize)]
struct Timestamps {
    start: u64,
}

/// Build the `SET_ACTIVITY` command for a live activity. `details`/`state`/the
/// small overlay are omitted when `None`; the PADE large asset and the run's
/// start timestamp are always included.
fn activity_payload(fields: ActivityFields<'_>) -> SetActivity<'_> {
    let ActivityFields {
        nonce,
        details,
        state,
        image,
        caption,
        started_at,
    } = fields;
    let activity = Activity {
        details,
        state,
        assets: Assets {
            large_image: ART_ASSET_KEY,
            large_text: ART_ASSET_CAPTION,
            small_image: image,
            small_text: caption,
        },
        timestamps: Timestamps { start: started_at },
    };
    set_activity_command(nonce, Some(activity))
}

/// Build the `SET_ACTIVITY` command that clears presence (a null activity).
fn clear_payload(nonce: &str) -> SetActivity<'_> {
    set_activity_command(nonce, None)
}

fn set_activity_command<'a>(nonce: &'a str, activity: Option<Activity<'a>>) -> SetActivity<'a> {
    SetActivity {
        command: SET_ACTIVITY,
        nonce,
        args: SetActivityArgs {
            pid: std::process::id(),
            activity,
        },
    }
}

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// A per-command nonce: an atomic counter combined with the current time, unique
/// within and across runs without needing a UUID crate.
fn next_nonce() -> String {
    let count = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{count}", now_milliseconds())
}

/// The socket names a Discord client may listen on, first choice first: one per
/// running client instance, `discord-ipc-0` through `discord-ipc-9`.
fn ipc_socket_names() -> impl Iterator<Item = String> {
    const IPC_SOCKET_SLOTS: u8 = 10;
    (0..IPC_SOCKET_SLOTS).map(|index| format!("discord-ipc-{index}"))
}

/// Open Discord's IPC named pipe, trying every [`ipc_socket_names`] slot; the
/// first that opens wins. A duplex message pipe opens read+write through plain
/// `OpenOptions` - no `unsafe`. `None` when none answer (Discord isn't running).
#[cfg(windows)]
fn connect() -> Option<Box<dyn DuplexStream>> {
    ipc_socket_names().find_map(|name| {
        let pipe = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(format!(r"\\.\pipe\{name}"))
            .ok()?;
        let stream: Box<dyn DuplexStream> = Box::new(pipe);
        Some(stream)
    })
}

/// Open Discord's IPC domain socket, trying every [`ipc_socket_names`] slot under
/// each candidate runtime directory. `None` when none answer.
#[cfg(unix)]
fn connect() -> Option<Box<dyn DuplexStream>> {
    use std::os::unix::net::UnixStream;

    socket_directories().into_iter().find_map(|directory| {
        ipc_socket_names().find_map(|name| {
            let stream = UnixStream::connect(directory.join(name)).ok()?;
            Some(Box::new(stream) as Box<dyn DuplexStream>)
        })
    })
}

/// Directories the Discord socket may live in, most-specific first: the XDG
/// runtime dir, then the temp dir, then `/tmp`.
#[cfg(unix)]
fn socket_directories() -> Vec<std::path::PathBuf> {
    let mut directories = Vec::new();
    for variable in ["XDG_RUNTIME_DIR", "TMPDIR"] {
        if let Some(value) = std::env::var_os(variable) {
            directories.push(std::path::PathBuf::from(value));
        }
    }
    directories.push(std::path::PathBuf::from("/tmp"));
    directories
}

/// Publish PADE's rich presence. `details` (the project line), `state` (the
/// language line), and `image`/`caption` (the small language overlay icon key and
/// its hover text) are all optional. Arg names are single words so the JS payload
/// maps 1:1 (no snake/camel conversion); the managed state is named `presence`
/// because the activity's own `state` field is a separate argument the frontend
/// sends. Best-effort: a missing Discord returns an error the frontend ignores.
#[tauri::command]
pub(crate) fn discord_set_activity(
    presence: State<DiscordState>,
    details: Option<ActivityText>,
    state: Option<ActivityText>,
    image: Option<ActivityText>,
    caption: Option<ActivityText>,
) -> Result<(), String> {
    presence.dispatch(Command::Set(OwnedActivity {
        details: details.map(String::from),
        state: state.map(String::from),
        image: image.map(String::from),
        caption: caption.map(String::from),
    }))
}

/// Far past what Discord displays, so only a malformed call is refused.
const MAXIMUM_ACTIVITY_TEXT_BYTES: usize = 4096;

fn check_activity_text(text: &str) -> Result<(), Refusal> {
    check_length(text, MAXIMUM_ACTIVITY_TEXT_BYTES)
}

checked_text!(
    /// One line or art-asset key of the rich presence.
    #[derive(Debug, Clone)]
    ActivityText,
    check_activity_text
);

/// Clear PADE's rich presence, keeping the connection for a later re-enable.
#[tauri::command]
pub(crate) fn discord_clear_activity(presence: State<DiscordState>) -> Result<(), String> {
    presence.dispatch(Command::Clear)
}
#[cfg(test)]
mod tests;
