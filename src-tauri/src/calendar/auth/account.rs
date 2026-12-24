//! Connecting and disconnecting: the flows around `sign_in` and the stored
//! grant. Both block on the network, so they run off the main thread.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::calendar::auth::client::client_of_this_user;
use crate::calendar::auth::grant::{GrantStore, Stored};
use crate::calendar::auth::oauth::revoke;
use crate::calendar::auth::sign_in::{sign_in, ConnectOutcome};
use crate::calendar::connection::{Calendar, Connection};
use crate::calendar::status::announce;
use crate::calendar::web::Https;
use crate::presence::busy::BusyTimes;
use crate::presence::Presence;

/// How a disconnect ended, as the card is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DisconnectOutcome {
    Revoked,
    /// Deleted here, but Google did not confirm the revoke.
    NotRevoked,
    NotDeleted,
}

/// Sign in and keep the grant, unless cancelled along the way.
fn sign_in_and_keep(app: &AppHandle, is_cancelled: &AtomicBool) -> ConnectOutcome {
    let Ok(client) = client_of_this_user() else {
        return ConnectOutcome::Unconfigured;
    };
    let open_browser = |url: String| app.opener().open_url(url, None::<&str>).is_ok();
    let grant = match sign_in(&Https::new(), &client, open_browser, is_cancelled) {
        Ok(grant) => grant,
        Err(outcome) => return outcome,
    };
    let Some(store) = GrantStore::of_this_user() else {
        return ConnectOutcome::NotSaved;
    };

    let calendar = app.state::<Calendar>();
    // A disconnect cancels before it takes this lock, so it can't fall between
    // the check and the save.
    let _files = calendar.files();
    if is_cancelled.load(Ordering::Relaxed) {
        return ConnectOutcome::Cancelled;
    }

    match store.save(&grant) {
        Ok(()) => ConnectOutcome::Connected,
        Err(error) => {
            eprintln!("[pade] calendar: could not save: {}", error.kind());
            ConnectOutcome::NotSaved
        }
    }
}

/// Connect, cancelling a sign-in already waiting. Returns once the browser came
/// back, the wait ran out or it was cancelled.
pub(in crate::calendar) fn connect(app: &AppHandle) -> ConnectOutcome {
    let is_cancelled: Arc<AtomicBool> = app.state::<Calendar>().state().begin_sign_in();
    announce(app);
    let outcome = sign_in_and_keep(app, &is_cancelled);

    let calendar = app.state::<Calendar>();
    let connection = Connection::unread();
    {
        let mut state = calendar.state();
        if !state.end_sign_in(&is_cancelled) {
            return outcome;
        }

        state.change_to(connection);
    }
    calendar.wake.notify_one();
    announce(app);
    outcome
}

/// Forget the connection here, then revoke it at Google; the files are gone
/// whether or not Google confirms.
pub(in crate::calendar) fn disconnect(app: &AppHandle) -> DisconnectOutcome {
    let Some(store) = GrantStore::of_this_user() else {
        return DisconnectOutcome::NotDeleted;
    };
    let calendar = app.state::<Calendar>();
    calendar.state().cancel_sign_in();
    let stored = {
        let _files = calendar.files();
        let stored = store.load();
        if let Err(error) = store.delete() {
            eprintln!("[pade] calendar: could not delete: {}", error.kind());
            return DisconnectOutcome::NotDeleted;
        }

        stored
    };
    {
        let mut state = calendar.state();
        state.change_to(Connection::Disconnected);
        app.state::<Presence>().set_busy(BusyTimes::default());
    }
    calendar.wake.notify_one();
    announce(app);

    let is_revoked = match stored {
        Stored::Grant(grant) => revoke(&Https::new(), &grant),
        Stored::Nothing => true,
        Stored::Damaged => false,
    };
    if is_revoked {
        DisconnectOutcome::Revoked
    } else {
        DisconnectOutcome::NotRevoked
    }
}
