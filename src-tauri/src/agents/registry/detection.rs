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
use crate::util::{off_worker_or_default, Requests};

/// Broadcast with the full list whenever a probe finds it changed.
const DETECTED_EVENT: &str = "agents://detected";
/// The slow fallback poll behind the on-demand re-detects.
const REDETECT_INTERVAL: Duration = Duration::from_secs(30);

/// The latest detection; `None` until the first probe finishes.
static DETECTED: Mutex<Option<Vec<Agent>>> = Mutex::new(None);
/// Numbers the probes: the window asks, the slow poll and a first detect can
/// overlap, and only the newest one begun may store and broadcast.
static PROBES: Requests = Requests::new();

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

/// One probe: stored, and broadcast when it differs from the cached list -
/// unless a newer probe began meanwhile, which stores in its place. The
/// broadcast goes out under the cache lock, so two probes' broadcasts can never
/// land in the opposite order of their stores.
fn redetect(app: &AppHandle) -> Vec<Agent> {
    let ticket = PROBES.begin();
    let agents = detect_installed();
    let mut detected = DETECTED.lock().unwrap_or_else(PoisonError::into_inner);
    let has_changed = settle(Settle {
        detected: &mut detected,
        is_latest: PROBES.is_latest(ticket),
        probed: &agents,
    });
    if has_changed {
        broadcast(app, &agents);
    }
    agents
}

/// A finished probe and the cache it would update.
struct Settle<'a, T> {
    detected: &'a mut Option<T>,
    is_latest: bool,
    probed: &'a T,
}

/// Store a probe's result when it is the newest begun, answering whether the
/// stored value changed (and so needs broadcasting).
fn settle<T: PartialEq + Clone>(
    Settle {
        detected,
        is_latest,
        probed,
    }: Settle<'_, T>,
) -> bool {
    if !is_latest {
        return false;
    }
    let has_changed = detected.as_ref() != Some(probed);
    *detected = Some(probed.clone());
    has_changed
}

fn broadcast(app: &AppHandle, agents: &[Agent]) {
    if let Err(error) = app.emit(DETECTED_EVENT, agents) {
        eprintln!("pade: could not broadcast the detected agents: {error}");
    }
}

#[cfg(test)]
mod tests {
    use crate::agents::registry::detection::{settle, Settle};
    use crate::util::Requests;

    /// Two overlapping probes finishing in reverse order: the older one must
    /// neither store nor broadcast over the newer result.
    #[test]
    fn an_older_probe_finishing_last_is_dropped() {
        let probes = Requests::new();
        let older = probes.begin();
        let newer = probes.begin();
        let mut detected = None;
        assert!(settle(Settle {
            detected: &mut detected,
            is_latest: probes.is_latest(newer),
            probed: &vec!["new"],
        }));
        assert!(!settle(Settle {
            detected: &mut detected,
            is_latest: probes.is_latest(older),
            probed: &vec!["old"],
        }));
        assert_eq!(detected, Some(vec!["new"]));
    }

    #[test]
    fn an_unchanged_result_is_not_broadcast_again() {
        let mut detected = Some(vec!["same"]);
        assert!(!settle(Settle {
            detected: &mut detected,
            is_latest: true,
            probed: &vec!["same"],
        }));
    }
}
