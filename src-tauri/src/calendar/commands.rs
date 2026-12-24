//! The commands the pacing card sends. None takes an argument.

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};

use crate::calendar::auth::account::{connect, disconnect, DisconnectOutcome};
use crate::calendar::auth::sign_in::ConnectOutcome;
use crate::calendar::connection::{Calendar, Connection};
use crate::calendar::read::schedule::SyncRequest;
use crate::calendar::status::{current_status, CalendarStatus};
use crate::util::{off_worker, since_unix_epoch};

/// Where the connection stands. Asking again is how an edited `.env` is picked
/// up.
#[tauri::command]
pub(crate) async fn calendar_status(app: AppHandle) -> Result<CalendarStatus, String> {
    off_worker(move || {
        let status = current_status(&app);
        let calendar = app.state::<Calendar>();
        let is_configured_again = {
            let mut state = calendar.state();
            let is_configured_again = state.connection == Connection::Unconfigured
                && matches!(status, CalendarStatus::Reading { .. });
            if is_configured_again {
                state.change_to(Connection::Reading);
            }
            is_configured_again
        };
        if is_configured_again {
            calendar.wake.notify_one();
        }
        Ok(status)
    })
    .await
}

#[tauri::command]
pub(crate) async fn calendar_connect(app: AppHandle) -> Result<ConnectOutcome, String> {
    off_worker(move || Ok(connect(&app))).await
}

/// Stop waiting for the browser.
#[tauri::command]
pub(crate) fn calendar_cancel_connect(app: AppHandle) {
    if let Some(is_cancelled) = app.state::<Calendar>().state().waiting_sign_in() {
        is_cancelled.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub(crate) async fn calendar_disconnect(app: AppHandle) -> Result<DisconnectOutcome, String> {
    off_worker(move || Ok(disconnect(&app))).await
}

/// "Sync now": ask the sync task for a read at once.
#[tauri::command]
pub(crate) fn calendar_sync(app: AppHandle) -> SyncRequest {
    let calendar = app.state::<Calendar>();
    let request = {
        let mut state = calendar.state();
        if state.connection.is_idle() {
            return SyncRequest::NotConnected;
        }

        state.schedule.ask(since_unix_epoch())
    };
    let is_started = request == SyncRequest::Started;
    if is_started {
        calendar.wake.notify_one();
    }
    request
}
