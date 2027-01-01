//! What the windows are told about the connection.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::calendar::auth::client::{client_of_this_user, MissingKeys};
use crate::calendar::connection::{Calendar, Connection};
use crate::calendar::read::profile::Profile;
use crate::calendar::read::schedule::Schedule;
use crate::calendar::web::CalendarProblem;
use crate::presence::busy::BusyInterval;
use crate::presence::Presence;
use crate::util::whole_milliseconds;

const STATUS_EVENT: &str = "calendar://status";

/// How the syncing stands, times in milliseconds since the Unix epoch.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncView {
    is_syncing: bool,
    /// When the last successful sync ended.
    synced_at: Option<u64>,
    /// Until when Google asked PADE to wait.
    retry_at: Option<u64>,
}

impl From<&Schedule> for SyncView {
    fn from(schedule: &Schedule) -> Self {
        let milliseconds = |time: Option<Duration>| time.map(whole_milliseconds);
        Self {
            is_syncing: schedule.is_syncing(),
            synced_at: milliseconds(schedule.synced_at()),
            retry_at: milliseconds(schedule.backoff_until()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum CalendarStatus {
    Disconnected,
    /// Connecting needs these `.env` keys first.
    Unconfigured {
        missing: MissingKeys,
        /// Whether a connection is kept, to be disconnected.
        is_connected: bool,
    },
    Connecting,
    Reading {
        sync: SyncView,
    },
    Connected {
        /// The busy stretch under way, else the next one.
        next: Option<BusyInterval>,
        /// Where the next stretch's event opens, when it is known.
        next_address: Option<String>,
        /// Why the event could not be read, when Google would not answer.
        next_address_problem: Option<CalendarProblem>,
        /// Who is connected, `None` until read or when it can't be.
        profile: Option<Profile>,
        sync: SyncView,
    },
    Unavailable {
        problem: CalendarProblem,
        sync: SyncView,
    },
}

/// While there is nothing read the `.env` is looked at afresh, so call this off
/// the main thread and the async workers.
pub(super) fn current_status(app: &AppHandle) -> CalendarStatus {
    let (connection, sync, profile, event_link, event_problem) = {
        let calendar = app.state::<Calendar>();
        let state = calendar.state();
        (
            state.connection,
            SyncView::from(&state.schedule),
            state.profile.clone(),
            state.event_link.clone(),
            state.event_problem,
        )
    };
    let unconfigured = |is_connected| {
        client_of_this_user()
            .err()
            .map(|missing| CalendarStatus::Unconfigured {
                missing,
                is_connected,
            })
    };
    match connection {
        Connection::Disconnected => unconfigured(false).unwrap_or(CalendarStatus::Disconnected),
        Connection::Unconfigured => unconfigured(true).unwrap_or(CalendarStatus::Reading { sync }),
        Connection::SigningIn => CalendarStatus::Connecting,
        Connection::Reading => CalendarStatus::Reading { sync },
        Connection::Connected => {
            let next = app.state::<Presence>().upcoming_busy();
            let next_address = event_link
                .filter(|link| next.is_some_and(|stretch| stretch.start == link.start))
                .map(|link| link.address);
            CalendarStatus::Connected {
                next,
                next_address,
                next_address_problem: event_problem,
                profile,
                sync,
            }
        }
        Connection::Failing(problem) => CalendarStatus::Unavailable { problem, sync },
    }
}

/// Serialises [`announce`]: the sign-in, disconnect and sync threads each take
/// a snapshot and emit it, and without this an older snapshot could be emitted
/// after a newer one and leave every window showing a stale status.
static ANNOUNCING: Mutex<()> = Mutex::new(());

/// Tell every window. Same threads as [`current_status`]. The snapshot is
/// taken and emitted under [`ANNOUNCING`], so the last announce to start is the
/// last one the windows see. Callers hold no calendar lock here.
pub(super) fn announce(app: &AppHandle) {
    let _announcing = ANNOUNCING.lock().unwrap_or_else(PoisonError::into_inner);
    if let Err(error) = app.emit(STATUS_EVENT, current_status(app)) {
        eprintln!("[pade] calendar: could not tell the windows: {error}");
    }
}
