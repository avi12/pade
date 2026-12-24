//! The one task that reads the calendar, when `schedule` says so. Being the only
//! reader, and awaiting each read, it never has two requests going.

use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::calendar::auth::client::client_of_this_user;
use crate::calendar::auth::grant::{GrantStore, Stored};
use crate::calendar::auth::oauth::access_token;
use crate::calendar::connection::{Calendar, Connection};
use crate::calendar::read::event_link::{read_event_link, EventLink};
use crate::calendar::read::free_busy::read_busy;
use crate::calendar::read::profile::{read_profile, Profile};
use crate::calendar::read::schedule::keeps_busy_times;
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
    is_profile_asked: bool,
    profile: Option<Profile>,
    event_link: Option<EventLink>,
    event_problem: Option<CalendarProblem>,
}

impl Found {
    /// Nothing can be read, so nothing counts as busy.
    fn nothing(connection: Connection) -> Self {
        Self {
            connection,
            busy: Some(BusyTimes::default()),
            is_profile_asked: false,
            profile: None,
            event_link: None,
            event_problem: None,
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
    let failing = |problem| Found {
        connection: Connection::Failing(problem),
        busy: (!keeps_busy_times(problem)).then(BusyTimes::default),
        is_profile_asked: false,
        profile: None,
        event_link: None,
        event_problem: None,
    };
    let token = match access_token(&web, &client, &grant) {
        Ok(token) => token,
        Err(problem) => return failing(problem),
    };
    let busy = match read_busy(&web, &token, now) {
        Ok(busy) => busy,
        Err(problem) => return failing(problem),
    };
    let event = busy
        .upcoming(now)
        .map(|stretch| read_event_link(&web, &token, stretch));
    let (event_link, event_problem) = match event {
        Some(Ok(link)) => (link, None),
        Some(Err(problem)) => (None, Some(problem)),
        None => (None, None),
    };
    Found {
        connection: Connection::Connected,
        is_profile_asked: is_profile_wanted,
        profile: is_profile_wanted
            .then(|| read_profile(&web, &token))
            .flatten(),
        event_link,
        event_problem,
        busy: Some(busy),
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
        state.event_link = found.event_link;
        state.event_problem = found.event_problem;
        if found.is_profile_asked {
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

pub(in crate::calendar) async fn run(app: AppHandle) {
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
