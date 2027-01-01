//! Whether the person is at the computer, and how often they are at each hour of
//! the week - what pacing's "work more while I'm here" reads.
//!
//! Windows says who is present (the `user-presence` crate subscribes to its
//! verdicts and the session lock, and reads Windows Update's other signs), a
//! connected calendar adds busy times (`busy`, filled by `crate::calendar`);
//! `tracker` judges whether to believe it, `forecast` resolves the sources,
//! `book` learns the hours and `windows_history` reads the ones Windows kept.
//! This file is the wiring: one tracker for the app, the file under the PADE
//! data directory, and the commands.

mod book;
pub(crate) mod busy;
pub(crate) mod clock;
mod forecast;
mod habit;
mod tracker;
mod windows_history;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager, State};

use crate::presence::busy::{BusyInterval, BusyTimes};
use crate::presence::clock::Moment;
use crate::presence::habit::Habit;
use crate::presence::tracker::{Memory, PresenceReading, Tracker};
use crate::presence::windows_history::HistoryCache;
use crate::util::{
    duration_from_milliseconds, off_worker, pade_data_directory, read_json, write_json_atomically,
};

const PRESENCE_FILE_NAME: &str = "presence-hours.json";
/// How often the time so far is added up and saved. Presence itself is never
/// polled: its changes arrive as events.
const SAVE_PERIOD: Duration = Duration::from_secs(60);

/// The app's one tracker and the last reading of Windows' history. The tracker's
/// lock is only held for in-memory work.
#[derive(Debug)]
pub(crate) struct Presence {
    tracker: Mutex<Tracker>,
    history: Mutex<HistoryCache>,
}

impl Presence {
    fn tracker(&self) -> MutexGuard<'_, Tracker> {
        self.tracker.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn history(&self) -> MutexGuard<'_, HistoryCache> {
        self.history.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What the connected calendar says is busy; empty without one.
    pub(crate) fn set_busy(&self, busy: BusyTimes) {
        self.tracker().set_busy(busy, Moment::now());
    }

    /// The busy stretch under way, else the next one.
    pub(crate) fn upcoming_busy(&self) -> Option<BusyInterval> {
        self.tracker().busy().upcoming(Moment::now().wall)
    }

    /// The first start or end of a busy stretch after `time`.
    pub(crate) fn busy_boundary_after(&self, time: Duration) -> Option<Duration> {
        self.tracker().busy().boundary_after(time)
    }
}

/// A time since the Unix epoch, or a span, as a window states it: in
/// milliseconds, refused when negative or not a number.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(try_from = "f64")]
pub(crate) struct Milliseconds(Duration);

impl TryFrom<f64> for Milliseconds {
    type Error = std::time::TryFromFloatSecsError;

    fn try_from(milliseconds: f64) -> Result<Self, Self::Error> {
        duration_from_milliseconds(milliseconds).map(Self)
    }
}

/// Whether the person is here, or why Windows' signal is not believed, and the
/// absences foretold up to `until`.
// `async` and off the main thread: it reads the registry, may decompress the
// in-use history and asks Windows for activity signs, none of which may stall
// the message pump.
#[tauri::command]
pub(crate) async fn presence_reading(
    app: AppHandle,
    until: Milliseconds,
) -> Result<PresenceReading, String> {
    off_worker(move || {
        let presence = app.state::<Presence>();
        let now = Moment::now();
        let history = presence.history().for_forecast(until.0, now.wall);
        let history = history.as_deref().map(|history| -> &dyn Habit { history });
        let has_activity_signs = user_presence::has_activity_signs();
        let mut tracker = presence.tracker();
        tracker.note_activity_signs(has_activity_signs, now);
        Ok(tracker.reading(until.0, history, now))
    })
    .await
}

/// The user typed or clicked in a PADE window.
#[tauri::command]
pub(crate) fn presence_user_input(presence: State<'_, Presence>) {
    presence.tracker().note_input(Moment::now());
}

/// How often the user has been away since PADE started.
#[tauri::command]
pub(crate) fn presence_breaks(presence: State<'_, Presence>) -> u64 {
    presence.tracker().breaks(Moment::now())
}

fn presence_file() -> Option<PathBuf> {
    pade_data_directory().map(|directory| directory.join(PRESENCE_FILE_NAME))
}

/// What the last run learned; nothing while there is no file or it can't be
/// read, which only means learning starts over.
fn load() -> Memory {
    presence_file()
        .and_then(|path| read_json(&path))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn save(memory: &Memory) -> std::io::Result<()> {
    let Some(path) = presence_file() else {
        return Err(std::io::Error::other("there is no PADE data directory"));
    };
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)?;
    }

    write_json_atomically(&path, memory)
}

fn watch(app: &AppHandle) {
    let handle = app.clone();
    let watched = user_presence::watch(move |signal| {
        handle
            .state::<Presence>()
            .tracker()
            .signal(signal, Moment::now());
    });
    if let Err(error) = watched {
        eprintln!("[pade] presence: Windows' signals are unavailable: {error:?}");
        app.state::<Presence>().tracker().fail_registration();
    }
}

async fn run(app: AppHandle) {
    let watching = app.clone();
    if let Err(error) = tauri::async_runtime::spawn_blocking(move || watch(&watching)).await {
        eprintln!("[pade] presence: the watch task failed: {error}");
    }

    let mut saved = app.state::<Presence>().tracker().memory().clone();
    let mut ticks = tokio::time::interval(SAVE_PERIOD);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        let memory = {
            let presence = app.state::<Presence>();
            let mut tracker = presence.tracker();
            tracker.advance(Moment::now());
            tracker.memory().clone()
        };
        let is_unchanged = memory == saved;
        if is_unchanged {
            continue;
        }

        let written =
            tauri::async_runtime::spawn_blocking(move || save(&memory).map(|()| memory)).await;
        match written {
            Ok(Ok(memory)) => saved = memory,
            Ok(Err(error)) => eprintln!("[pade] presence: could not save the hours: {error}"),
            Err(error) => eprintln!("[pade] presence: the save task failed: {error}"),
        }
    }
}

/// Manage the tracker, with what the last run learned, and start watching.
pub(crate) fn init(app: &AppHandle) {
    app.manage(Presence {
        tracker: Mutex::new(Tracker::new(load())),
        history: Mutex::default(),
    });
    tauri::async_runtime::spawn(run(app.clone()));
}

#[cfg(test)]
mod tests {
    use crate::presence::Milliseconds;
    use std::time::Duration;

    #[test]
    fn a_reset_time_is_milliseconds_since_the_epoch() {
        let reset: Milliseconds = serde_json::from_str("1500").expect("a time");
        assert_eq!(reset.0, Duration::from_millis(1500));
        assert!(serde_json::from_str::<Milliseconds>("-1").is_err());
    }
}
