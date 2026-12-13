//! The one task that reads the calendar, when `schedule` says so. Being the only
//! reader, and awaiting each read, it never has two requests going.

use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::calendar::client::client_of_this_user;
use crate::calendar::connection::{Calendar, Connection};
use crate::calendar::free_busy::read_busy;
use crate::calendar::grant::{GrantStore, Stored};
use crate::calendar::profile::{read_profile, Profile};
use crate::calendar::schedule::keeps_busy_times;
use crate::calendar::status::announce;
use crate::calendar::web::{CalendarProblem, Https};
use crate::presence::busy::BusyTimes;
use crate::presence::clock::Moment;
use crate::presence::Presence;

/// How long to wait before looking again after a look that itself failed.
const FAILED_LOOK_PAUSE: Duration = Duration::from_mins(1);

/// What one read found.
struct Found {
    connection: Connection,
    /// `None` leaves the busy times as they are.
    busy: Option<BusyTimes>,
    /// Set when the profile was asked for in this read.
    asked_profile: bool,
    profile: Option<Profile>,
}

impl Found {
    /// Nothing can be read, so nothing counts as busy.
    fn nothing(connection: Connection) -> Self {
        Self {
            connection,
            busy: Some(BusyTimes::default()),
            asked_profile: false,
            profile: None,
        }
    }

    fn problem(&self) -> Option<CalendarProblem> {
        match self.connection {
            Connection::Failing(problem) => Some(problem),
            _ => None,
        }
    }
}

fn read(store: &GrantStore, now: Duration, is_profile_wanted: bool) -> Found {
    let grant = match store.load() {
        Stored::Nothing => return Found::nothing(Connection::Disconnected),
        Stored::Damaged => {
            return Found::nothing(Connection::Failing(CalendarProblem::Expired));
        }
        Stored::Grant(grant) => grant,
    };
    let Ok(client) = client_of_this_user() else {
        return Found::nothing(Connection::Unconfigured);
    };
    let web = Https::new();
    match read_busy(&web, &client, &grant, now) {
        Ok(busy) => Found {
            connection: Connection::Connected,
            busy: Some(busy),
            asked_profile: is_profile_wanted,
            profile: is_profile_wanted
                .then(|| read_profile(&web, &client, &grant))
                .flatten(),
        },
        Err(problem) => Found {
            connection: Connection::Failing(problem),
            busy: (!keeps_busy_times(problem)).then(BusyTimes::default),
            asked_profile: false,
            profile: None,
        },
    }
}

/// Sync if one is due. Answers how long until the next look, `None` to wait for
/// a change. Blocks on the network.
fn look(app: &AppHandle) -> Option<Duration> {
    let store = GrantStore::of_this_user()?;
    let now = Moment::now();
    let (generation, is_profile_wanted) = {
        let calendar = app.state::<Calendar>();
        let mut state = calendar.state();
        if state.connection.is_idle() {
            return None;
        }

        let boundary = state
            .schedule
            .ended_at()
            .and_then(|ended| app.state::<Presence>().busy_boundary_after(ended));
        if !state.schedule.begin_if_due(now, boundary) {
            return Some(state.schedule.sleep_for(now.wall, boundary));
        }

        (state.generation(), !state.is_profile_asked)
    };
    announce(app);
    let found = read(&store, now.wall, is_profile_wanted);

    {
        let calendar = app.state::<Calendar>();
        let mut state = calendar.state();
        let is_outdated = state.generation() != generation;
        if is_outdated {
            state.schedule.abandon();
            return Some(Duration::ZERO);
        }

        state.schedule.finish(Moment::now().wall, found.problem());
        state.connection = found.connection;
        if found.asked_profile {
            state.is_profile_asked = true;
            state.profile = found.profile;
        }
        if let Some(busy) = found.busy {
            app.state::<Presence>().set_busy(busy);
        }
    }
    announce(app);
    Some(Duration::ZERO)
}

pub(super) async fn run(app: AppHandle) {
    loop {
        let worker = app.clone();
        let next = match tauri::async_runtime::spawn_blocking(move || look(&worker)).await {
            Ok(next) => next,
            Err(error) => {
                eprintln!("[pade] calendar: the sync task failed: {error}");
                app.state::<Calendar>().state().schedule.abandon();
                Some(FAILED_LOOK_PAUSE)
            }
        };
        let calendar = app.state::<Calendar>();
        let woken = calendar.wake.notified();
        if let Some(delay) = next {
            // Woken or out of time, either way it is time to look.
            let _woken_or_timed_out = tokio::time::timeout(delay, woken).await;
        } else {
            woken.await;
        }
    }
}
