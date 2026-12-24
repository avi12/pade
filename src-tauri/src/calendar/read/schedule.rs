//! When to read the calendar: every [`SYNC_PERIOD`], when the PC wakes, when a
//! busy stretch starts or ends, and when the user asks - one read at a time,
//! and never inside a rate limit's backoff. Pure: the clocks are parameters.

use std::time::Duration;

use serde::Serialize;

use crate::calendar::web::CalendarProblem;
use crate::presence::clock::Moment;

/// How long a reading stands. Every sync, however it started, restarts it.
const SYNC_PERIOD: Duration = Duration::from_mins(5);
/// The first retry after a failure that is not a rate limit; doubled up to
/// [`SYNC_PERIOD`].
const FIRST_RETRY: Duration = Duration::from_mins(1);
/// A rate limit's backoff starts at [`SYNC_PERIOD`] and doubles up to this.
const LONGEST_BACKOFF: Duration = Duration::from_hours(1);
/// How long the task sleeps at most, so a sleeping PC is noticed soon after it
/// wakes.
const WAKE_CHECK: Duration = Duration::from_secs(30);
/// The shortest sleep, so a look that finds nothing to start never spins.
const SHORTEST_SLEEP: Duration = Duration::from_secs(1);

/// What asking for a sync did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncRequest {
    Started,
    AlreadySyncing,
    /// Google asked PADE to wait, and asking does not change that.
    BackingOff,
    NotConnected,
}

/// Doubles `first` per failure after the first, up to `longest`.
fn doubled(first: Duration, failures: u32, longest: Duration) -> Duration {
    let factor = 2_u32.saturating_pow(failures.saturating_sub(1));
    first.saturating_mul(factor).min(longest)
}

#[derive(Debug, Default)]
pub(in crate::calendar) struct Schedule {
    is_syncing: bool,
    is_asked: bool,
    /// When the last sync ended, however it went.
    ended_at: Option<Duration>,
    /// When the last successful one did.
    synced_at: Option<Duration>,
    problem: Option<CalendarProblem>,
    failures: u32,
    last_look: Option<Moment>,
}

impl Schedule {
    pub(in crate::calendar) fn is_syncing(&self) -> bool {
        self.is_syncing
    }

    pub(in crate::calendar) fn synced_at(&self) -> Option<Duration> {
        self.synced_at
    }

    pub(in crate::calendar) fn ended_at(&self) -> Option<Duration> {
        self.ended_at
    }

    /// Until when a rate limit holds everything back.
    pub(in crate::calendar) fn backoff_until(&self) -> Option<Duration> {
        let is_rate_limited = self.problem == Some(CalendarProblem::RateLimited);
        self.ended_at
            .filter(|_| is_rate_limited)
            .map(|ended| ended + doubled(SYNC_PERIOD, self.failures, LONGEST_BACKOFF))
    }

    fn is_backing_off(&self, now: Duration) -> bool {
        self.backoff_until().is_some_and(|until| now < until)
    }

    /// When the timer alone asks for the next sync; `None` once only
    /// connecting again helps.
    fn timer_due(&self) -> Option<Duration> {
        let Some(ended) = self.ended_at else {
            return Some(Duration::ZERO);
        };
        match self.problem {
            None => Some(ended + SYNC_PERIOD),
            Some(CalendarProblem::Expired) => None,
            Some(CalendarProblem::RateLimited) => self.backoff_until(),
            Some(_) => Some(ended + doubled(FIRST_RETRY, self.failures, SYNC_PERIOD)),
        }
    }

    /// Whether the PC slept since the last look.
    fn has_woken(&mut self, now: Moment) -> bool {
        self.last_look
            .replace(now)
            .is_some_and(|last| now.has_slept_since(last))
    }

    /// Take a due sync: `boundary` is the first start or end of a busy stretch
    /// after the last sync. Never while one runs.
    pub(in crate::calendar) fn begin_if_due(
        &mut self,
        now: Moment,
        boundary: Option<Duration>,
    ) -> bool {
        let has_woken = self.has_woken(now);
        let can_start = !self.is_syncing
            && !self.is_backing_off(now.wall)
            && self.problem != Some(CalendarProblem::Expired);
        if !can_start {
            return false;
        }

        let is_timer_due = self.timer_due().is_some_and(|due| now.wall >= due);
        let is_at_boundary = boundary.is_some_and(|boundary| now.wall >= boundary);
        let is_due = self.is_asked || has_woken || is_timer_due || is_at_boundary;
        if is_due {
            self.is_asked = false;
            self.is_syncing = true;
        }
        is_due
    }

    /// How long to sleep before looking again.
    pub(in crate::calendar) fn sleep_for(
        &self,
        now: Duration,
        boundary: Option<Duration>,
    ) -> Duration {
        let held_until = self.backoff_until().unwrap_or_default();
        [self.timer_due(), boundary]
            .into_iter()
            .flatten()
            .map(|due| due.max(held_until).saturating_sub(now))
            .chain([WAKE_CHECK])
            .min()
            .unwrap_or(WAKE_CHECK)
            .max(SHORTEST_SLEEP)
    }

    /// The user pressed "Sync now".
    pub(in crate::calendar) fn ask(&mut self, now: Duration) -> SyncRequest {
        if self.is_syncing {
            return SyncRequest::AlreadySyncing;
        }
        if self.is_backing_off(now) {
            return SyncRequest::BackingOff;
        }
        let is_ended = self.problem == Some(CalendarProblem::Expired);
        if is_ended {
            return SyncRequest::NotConnected;
        }

        self.is_asked = true;
        SyncRequest::Started
    }

    /// The running sync ended.
    pub(in crate::calendar) fn finish(&mut self, now: Duration, problem: Option<CalendarProblem>) {
        self.is_syncing = false;
        self.ended_at = Some(now);
        self.problem = problem;
        if problem.is_some() {
            self.failures = self.failures.saturating_add(1);
        } else {
            self.failures = 0;
            self.synced_at = Some(now);
        }
    }

    /// The running sync's answer no longer applies.
    pub(in crate::calendar) fn abandon(&mut self) {
        self.is_syncing = false;
    }

    /// The connection changed: start over, due at once. A sync still running
    /// stays counted, so nothing overlaps it.
    pub(in crate::calendar) fn restart(&mut self) {
        *self = Self {
            is_syncing: self.is_syncing,
            last_look: self.last_look,
            ..Self::default()
        };
    }
}

/// Whether the busy times already read still count after this problem. Being
/// asked to slow down says nothing against them; everything else means PADE
/// behaves as if not connected.
pub(in crate::calendar) fn keeps_busy_times(problem: CalendarProblem) -> bool {
    problem == CalendarProblem::RateLimited
}

#[cfg(test)]
mod tests {
    use crate::calendar::read::schedule::*;

    const MINUTE: Duration = Duration::from_secs(60);
    const START: Duration = Duration::from_hours(1_000);
    const BOOT: Duration = Duration::from_hours(1);
    const LONG_SLEEP: Duration = Duration::from_hours(2);
    /// Minutes after the start at which a test does something.
    const PRESSED_AT: u32 = 3;
    const FIRST_BACKOFF_END: u32 = 5;
    const SECOND_BACKOFF_END: u32 = 15;
    const AFTER_SLEEP: u32 = 3;

    /// A PC awake the whole time, `minutes` after the start.
    fn moment(minutes: u32) -> Moment {
        Moment {
            wall: START + MINUTE * minutes,
            awake: BOOT + MINUTE * minutes,
        }
    }

    fn synced(schedule: &mut Schedule, minutes: u32, problem: Option<CalendarProblem>) {
        assert!(schedule.begin_if_due(moment(minutes), None), "at {minutes}");
        schedule.finish(moment(minutes).wall, problem);
    }

    fn is_due(schedule: &mut Schedule, minutes: u32) -> bool {
        schedule.begin_if_due(moment(minutes), None)
    }

    #[test]
    fn the_button_syncs_at_once_and_restarts_the_timer() {
        let mut schedule = Schedule::default();
        synced(&mut schedule, 0, None);
        assert!(!is_due(&mut schedule, 3));
        assert_eq!(schedule.ask(moment(3).wall), SyncRequest::Started);
        synced(&mut schedule, PRESSED_AT, None);
        assert!(!is_due(&mut schedule, 5));
        assert!(!is_due(&mut schedule, 7));
        assert!(is_due(&mut schedule, 8));
    }

    #[test]
    fn nothing_starts_while_a_sync_runs() {
        let mut schedule = Schedule::default();
        assert!(is_due(&mut schedule, 0));
        assert_eq!(schedule.ask(moment(1).wall), SyncRequest::AlreadySyncing);
        assert!(!schedule.begin_if_due(moment(10), Some(moment(2).wall)));
        schedule.restart();
        assert!(!is_due(&mut schedule, 11));
        schedule.abandon();
        assert!(is_due(&mut schedule, 11));
    }

    #[test]
    fn a_rate_limit_holds_back_the_button_boundaries_and_the_timer() {
        let mut schedule = Schedule::default();
        synced(&mut schedule, 0, Some(CalendarProblem::RateLimited));
        assert_eq!(schedule.backoff_until(), Some(moment(5).wall));
        assert_eq!(schedule.ask(moment(1).wall), SyncRequest::BackingOff);
        assert!(!schedule.begin_if_due(moment(2), Some(moment(1).wall)));
        synced(
            &mut schedule,
            FIRST_BACKOFF_END,
            Some(CalendarProblem::RateLimited),
        );
        assert!(!is_due(&mut schedule, 14));
        synced(&mut schedule, SECOND_BACKOFF_END, None);
        assert_eq!(schedule.backoff_until(), None);
        assert_eq!(schedule.synced_at(), Some(moment(15).wall));
    }

    #[test]
    fn other_failures_retry_sooner_and_the_button_may_cut_in() {
        let mut schedule = Schedule::default();
        synced(&mut schedule, 0, Some(CalendarProblem::Offline));
        synced(&mut schedule, 1, Some(CalendarProblem::Offline));
        assert!(!is_due(&mut schedule, 2));
        assert_eq!(schedule.ask(moment(2).wall), SyncRequest::Started);
        synced(&mut schedule, 2, Some(CalendarProblem::Offline));
        assert!(!is_due(&mut schedule, 5));
        assert!(is_due(&mut schedule, 6));
    }

    #[test]
    fn an_ended_grant_waits_for_connecting_again() {
        let mut schedule = Schedule::default();
        synced(&mut schedule, 0, Some(CalendarProblem::Expired));
        assert!(!is_due(&mut schedule, 60));
        assert_eq!(schedule.ask(moment(60).wall), SyncRequest::NotConnected);
        schedule.restart();
        assert!(is_due(&mut schedule, 61));
    }

    #[test]
    fn a_busy_stretch_starting_or_ending_and_a_wake_sync_early() {
        let mut schedule = Schedule::default();
        synced(&mut schedule, 0, None);
        let boundary = Some(moment(2).wall);
        assert!(!schedule.begin_if_due(moment(1), boundary));
        assert_eq!(schedule.sleep_for(moment(1).wall, boundary), WAKE_CHECK);
        assert!(schedule.begin_if_due(moment(2), boundary));
        schedule.finish(moment(2).wall, None);

        let woken = Moment {
            wall: moment(AFTER_SLEEP).wall + LONG_SLEEP,
            awake: moment(AFTER_SLEEP).awake,
        };
        assert!(!is_due(&mut schedule, 3));
        assert!(schedule.begin_if_due(woken, None));
    }
}
