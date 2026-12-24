//! The app's one connection as it stands in memory.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::Notify;

use crate::calendar::auth::grant::GrantStore;
use crate::calendar::read::event_link::EventLink;
use crate::calendar::read::profile::Profile;
use crate::calendar::read::schedule::Schedule;
use crate::calendar::web::CalendarProblem;

/// Where the connection stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Connection {
    Disconnected,
    SigningIn,
    /// A grant is kept, but the client keys are gone.
    Unconfigured,
    /// Connected, before the first answer.
    Reading,
    Connected,
    Failing(CalendarProblem),
}

impl Connection {
    /// Where things stand before Google was asked: reading once a grant is
    /// kept.
    pub(super) fn unread() -> Self {
        let is_kept = GrantStore::of_this_user().is_some_and(|store| store.is_kept());
        if is_kept {
            Self::Reading
        } else {
            Self::Disconnected
        }
    }

    /// Whether there is nothing to read until something changes.
    pub(super) fn is_idle(self) -> bool {
        matches!(self, Self::Disconnected | Self::SigningIn)
    }
}

#[derive(Debug)]
pub(super) struct State {
    pub(super) connection: Connection,
    pub(super) schedule: Schedule,
    /// Raised by every connect and disconnect, so a read that started before
    /// one is dropped.
    generation: u64,
    /// Who is connected, once read.
    pub(super) profile: Option<Profile>,
    /// The event the next busy stretch is, as of the last read.
    pub(super) event_link: Option<EventLink>,
    /// Why the event could not be read, when Google would not answer.
    pub(super) event_problem: Option<CalendarProblem>,
    /// Whether the profile was asked for since this connection began, so a
    /// grant that cannot read it is not asked again on every sync.
    pub(super) is_profile_asked: bool,
    /// Set while a sign-in waits; setting its flag cancels it.
    sign_in: Option<Arc<AtomicBool>>,
}

impl State {
    pub(super) fn generation(&self) -> u64 {
        self.generation
    }

    pub(super) fn cancel_sign_in(&mut self) {
        if let Some(is_cancelled) = self.sign_in.take() {
            is_cancelled.store(true, Ordering::Relaxed);
        }
    }

    /// The flag of the sign-in still waiting.
    pub(super) fn waiting_sign_in(&self) -> Option<&Arc<AtomicBool>> {
        self.sign_in.as_ref()
    }

    /// Wait for a new sign-in, cancelling one already waiting.
    pub(super) fn begin_sign_in(&mut self) -> Arc<AtomicBool> {
        self.cancel_sign_in();
        let is_cancelled = Arc::new(AtomicBool::new(false));
        self.sign_in = Some(Arc::clone(&is_cancelled));
        self.change_to(Connection::SigningIn);
        is_cancelled
    }

    /// Whether `is_cancelled` belongs to the sign-in still waiting, which then
    /// stops waiting.
    pub(super) fn end_sign_in(&mut self, is_cancelled: &Arc<AtomicBool>) -> bool {
        let is_current = self
            .sign_in
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, is_cancelled));
        if is_current {
            self.sign_in = None;
        }
        is_current
    }

    /// A connect or disconnect: what was read or scheduled no longer applies.
    pub(super) fn change_to(&mut self, connection: Connection) {
        self.connection = connection;
        self.generation = self.generation.saturating_add(1);
        self.profile = None;
        self.event_link = None;
        self.event_problem = None;
        self.is_profile_asked = false;
        self.schedule.restart();
    }
}

/// The app's one connection. `state` covers in-memory work only; `files` is
/// held over the grant file's writes and deletes.
#[derive(Debug)]
pub(crate) struct Calendar {
    state: Mutex<State>,
    files: Mutex<()>,
    /// Tells the sync task to look again.
    pub(super) wake: Notify,
}

impl Calendar {
    pub(super) fn new(connection: Connection) -> Self {
        Self {
            state: Mutex::new(State {
                connection,
                schedule: Schedule::default(),
                generation: 0,
                profile: None,
                event_link: None,
                event_problem: None,
                is_profile_asked: false,
                sign_in: None,
            }),
            files: Mutex::new(()),
            wake: Notify::new(),
        }
    }

    pub(super) fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn files(&self) -> MutexGuard<'_, ()> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
