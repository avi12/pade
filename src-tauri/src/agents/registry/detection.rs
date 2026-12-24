//! The one detection of installed agents for the whole app. Detection spawns a
//! probe per agent, so it runs here once and is cached: every window reads the
//! cache, a window asks for a fresh probe only when the user may have installed
//! one (it came back into view, or Reload), a slow poll catches the rest, and a
//! changed list is broadcast to every window.
//!
//! Both commands are async and probe on a blocking worker: detection reads the
//! live PATH and stats a few hundred candidate files, and Tauri's main thread
//! also drives Windows' window move loop, so a synchronous probe would stall
//! dragging.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::agents::{detect_installed, Agent};
use crate::util::off_worker_or_default;

/// Broadcast with the full list whenever a probe finds it changed.
const DETECTED_EVENT: &str = "agents://detected";
/// The slow fallback poll behind the on-demand re-detects.
const REDETECT_INTERVAL: Duration = Duration::from_secs(30);

/// The latest detection; `None` until the first probe finishes.
static DETECTED: Mutex<Option<Vec<Agent>>> = Mutex::new(None);

/// Every installed agent backend, with the shell fallback last so the list is
/// never empty. Answers from the cache; only the first call probes.
#[tauri::command]
pub(crate) async fn agents_detect(app: AppHandle) -> Vec<Agent> {
    if let Some(agents) = cached() {
        return agents;
    }
    agents_redetect(app).await
}

/// Probe again now, store the result and broadcast it if it changed.
#[tauri::command]
pub(crate) async fn agents_redetect(app: AppHandle) -> Vec<Agent> {
    off_worker_or_default(move || redetect(&app)).await
}

/// Start the slow poll that keeps the cache fresh while no window asks.
pub(crate) fn init(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(REDETECT_INTERVAL);
        redetect(&app);
    });
}

fn cached() -> Option<Vec<Agent>> {
    DETECTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// One probe: stored, and broadcast when it differs from the cached list.
fn redetect(app: &AppHandle) -> Vec<Agent> {
    let agents = detect_installed();
    let previous = DETECTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(agents.clone());
    let has_changed = previous.as_ref() != Some(&agents);
    if has_changed {
        broadcast(app, &agents);
    }
    agents
}

fn broadcast(app: &AppHandle, agents: &[Agent]) {
    if let Err(error) = app.emit(DETECTED_EVENT, agents) {
        eprintln!("pade: could not broadcast the detected agents: {error}");
    }
}
