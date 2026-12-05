//! Windows' own in-use history as a source of the weekly habit: for each
//! weekday and quarter hour, how many recorded weeks the PC sat idle.
//!
//! The value is undocumented, so anything unexpected means this source says
//! nothing. It lags by hours: it tells the pattern, never whether the user is
//! here now. Only the weekly counts are kept, in memory.

mod container;

use std::sync::Arc;
use std::time::Duration;

use crate::presence::forecast::AbsenceSource;
use crate::presence::habit::{Evidence, Habit};

/// Windows rewrites the value every few hours at most.
const REREAD_AFTER: Duration = Duration::from_hours(1);
const SECONDS_PER_DAY: u64 = 24 * 60 * 60;
const DAYS_PER_WEEK: u8 = 7;
/// 1970-01-01 was a Thursday, counting from Sunday.
const EPOCH_WEEKDAY: u64 = 4;
const QUARTERS_PER_DAY: usize = 96;
const SECONDS_PER_QUARTER: u64 = 15 * 60;

/// A date on the local clock, in days since 1970-01-01.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct LocalDay(u64);

impl LocalDay {
    fn containing(local: Duration) -> Self {
        Self(local.as_secs() / SECONDS_PER_DAY)
    }

    /// Counted from Sunday.
    fn weekday(self) -> u64 {
        let week = u64::from(DAYS_PER_WEEK);
        (self.0 % week + EPOCH_WEEKDAY) % week
    }

    /// Where its weekday starts in a week of quarter hours.
    fn first_quarter(self) -> Option<usize> {
        usize::try_from(self.weekday())
            .ok()
            .map(|weekday| weekday * QUARTERS_PER_DAY)
    }
}

/// Why the history says nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rejection {
    Unavailable(activity_history::HistoryError),
    Container,
    Checksum,
    Layout,
    Stale,
    NeverInUse,
}

/// What the local clock showed at a time since the epoch.
type LocalClock = fn(Duration) -> Option<Duration>;

/// The history as a week of quarter hours, Sunday first.
#[derive(Debug)]
pub(crate) struct WindowsHabit {
    week: Vec<Evidence>,
    local_clock: LocalClock,
}

impl Habit for WindowsHabit {
    fn source(&self) -> AbsenceSource {
        AbsenceSource::WindowsHistory
    }

    fn evidence(&self, time: Duration) -> Evidence {
        let Some(local) = (self.local_clock)(time) else {
            return Evidence::default();
        };
        let quarter = usize::try_from(local.as_secs() % SECONDS_PER_DAY / SECONDS_PER_QUARTER);
        LocalDay::containing(local)
            .first_quarter()
            .zip(quarter.ok())
            .and_then(|(first, quarter)| self.week.get(first + quarter))
            .copied()
            .unwrap_or_default()
    }
}

fn read_from_windows(now: Duration) -> Result<WindowsHabit, Rejection> {
    let stored = activity_history::stored_history().map_err(Rejection::Unavailable)?;
    let expanded = container::open(&stored, activity_history::decompress_xpress_huffman)?;
    let today = activity_history::local_clock(now)
        .map(LocalDay::containing)
        .ok_or(Rejection::Layout)?;
    Ok(WindowsHabit {
        week: container::week(&expanded, today)?,
        local_clock: activity_history::local_clock,
    })
}

/// The last reading, kept until it is worth taking again.
#[derive(Debug, Default)]
pub(crate) struct HistoryCache {
    read_at: Option<Duration>,
    habit: Option<Arc<WindowsHabit>>,
    has_logged: bool,
}

impl HistoryCache {
    /// The history for a forecast up to `until`; nothing is read when no time
    /// ahead is asked about.
    pub(crate) fn for_forecast(
        &mut self,
        until: Duration,
        now: Duration,
    ) -> Option<Arc<WindowsHabit>> {
        self.read_with(until, now, read_from_windows)
    }

    fn read_with(
        &mut self,
        until: Duration,
        now: Duration,
        read: impl FnOnce(Duration) -> Result<WindowsHabit, Rejection>,
    ) -> Option<Arc<WindowsHabit>> {
        let is_looking_ahead = until > now;
        if !is_looking_ahead {
            return None;
        }

        let is_fresh = self
            .read_at
            .is_some_and(|read_at| now.abs_diff(read_at) < REREAD_AFTER);
        if is_fresh {
            return self.habit.clone();
        }

        self.read_at = Some(now);
        self.habit = match read(now) {
            Ok(habit) => Some(Arc::new(habit)),
            Err(rejection) => {
                if !self.has_logged {
                    self.has_logged = true;
                    eprintln!("[pade] presence: Windows' usage history is not used: {rejection:?}");
                }
                None
            }
        };
        self.habit.clone()
    }
}

#[cfg(test)]
mod tests;
