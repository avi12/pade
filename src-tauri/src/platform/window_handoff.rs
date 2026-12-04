//! Handing sessions from one PADE window to another: a live session moved into
//! a new window (shift-click in the left rail), every session of a window
//! merged into another before it closes, or a conversation resumed in a new
//! window.
//!
//! A hand-off is two things that must travel together: the live PTYs change
//! owner (`pty::transfer_sessions` - in the PTY host, the processes keep running untouched), and
//! the receiving window learns what it now holds - an opaque payload the
//! frontend wrote and validates on arrival (zod), parked here per receiving
//! window until it takes it. A window that already runs is told by the
//! `window://handoff` event; a window being created takes its parked payloads
//! as it boots, so neither can miss one.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::platform::window::label::WindowLabel;
use crate::terminal::pty::transfer_sessions;
use crate::terminal::pty_host::client::HostClient;
use crate::terminal::requests::{check_length, checked_text};
use crate::util::validated::{Identifier, Refusal};

/// The event a receiving window takes its parked hand-offs on.
const HANDOFF_EVENT: &str = "window://handoff";
/// A hand-off payload names a few sessions and a conversation; anything larger
/// is a malformed request.
const MAXIMUM_HANDOFF_BYTES: usize = 64 * 1024;
/// How many hand-offs may wait for one window before it takes them.
const MAXIMUM_PARKED_HANDOFFS: usize = 16;

fn check_handoff_payload(payload: &str) -> Result<(), Refusal> {
    check_length(payload, MAXIMUM_HANDOFF_BYTES)
}

checked_text!(
    /// The webview's own description of what it hands off, opaque here.
    #[derive(Default)]
    HandoffPayload,
    check_handoff_payload
);

/// The session ids as the PTY host takes them.
pub(crate) fn session_ids(sessions: Vec<Identifier>) -> Vec<String> {
    sessions.into_iter().map(String::from).collect()
}

/// Hand-off payloads waiting for their receiving window, keyed by its label.
#[derive(Default, Debug)]
pub(crate) struct WindowHandoffs(Mutex<HashMap<String, Vec<String>>>);

/// Move `sessions` from window `from` to window `to` and park `payload` for
/// `to`. The PTYs move first: when they cannot (one is gone, or `to` is full),
/// nothing is parked and the sending window keeps everything.
pub(crate) async fn hand_off(
    app: &AppHandle,
    from: &str,
    to: &str,
    sessions: &[String],
    payload: HandoffPayload,
) -> Result<(), String> {
    let host = app.state::<HostClient>();
    transfer_sessions(&host, from, to, sessions).await?;
    let is_parked = park(app, to, payload.into())?;
    if !is_parked {
        transfer_sessions(&host, to, from, sessions).await?;
        return Err("the receiving window has too many hand-offs waiting".into());
    }
    Ok(())
}

/// Park `payload` for window `to`, unless too many already wait there.
fn park(app: &AppHandle, to: &str, payload: String) -> Result<bool, String> {
    let handoffs = app.state::<WindowHandoffs>();
    let mut parked = handoffs.0.lock().map_err(|error| error.to_string())?;
    let waiting = parked.entry(to.to_string()).or_default();
    let is_parking_full = waiting.len() >= MAXIMUM_PARKED_HANDOFFS;
    if is_parking_full {
        return Ok(false);
    }
    waiting.push(payload);
    Ok(true)
}

/// Give back sessions a hand-off moved to a window that never came to be, so
/// the sending window still owns them.
pub(crate) async fn undo_hand_off(app: &AppHandle, from: &str, to: &str, sessions: &[String]) {
    let host = app.state::<HostClient>();
    if let Err(error) = transfer_sessions(&host, to, from, sessions).await {
        eprintln!("[pade] could not return sessions after a failed hand-off: {error}");
    }
    forget(app, to);
}

/// Hand the calling window's `sessions` to the open window `to`, focus it, and
/// tell it to take them. False when `to` is not an open window. Async: moving
/// the sessions is a round trip to the PTY host.
#[tauri::command]
pub(crate) async fn window_hand_off(
    app: AppHandle,
    window: WebviewWindow,
    to: WindowLabel,
    sessions: Vec<Identifier>,
    payload: HandoffPayload,
) -> Result<bool, String> {
    let to: &str = &to;
    let is_other_open_window = to != window.label() && app.get_webview_window(to).is_some();
    if !is_other_open_window {
        return Ok(false);
    }
    hand_off(&app, window.label(), to, &session_ids(sessions), payload).await?;
    let _ = app.emit_to(to, HANDOFF_EVENT, ());
    if let Some(target) = app.get_webview_window(to) {
        let _ = target.unminimize();
        let _ = target.set_focus();
    }
    Ok(true)
}

/// The hand-offs parked for the calling window, removed as they are taken.
#[tauri::command]
pub(crate) fn window_take_handoffs(
    window: WebviewWindow,
    state: State<WindowHandoffs>,
) -> Vec<String> {
    state
        .0
        .lock()
        .ok()
        .and_then(|mut parked| parked.remove(window.label()))
        .unwrap_or_default()
}

/// Drop whatever still waits for a window that closed.
pub(crate) fn forget(app: &AppHandle, label: &str) {
    if let Ok(mut parked) = app.state::<WindowHandoffs>().0.lock() {
        parked.remove(label);
    }
}

pub(crate) fn init(app: &AppHandle) {
    app.manage(WindowHandoffs::default());
}
