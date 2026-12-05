//! What Windows' signals add up to, and whether they can be believed. Pure: the
//! clock is a parameter.
//!
//! A stretch is learned only once it ends the way a working signal ends it: time
//! at the computer when Windows later says the user went inactive (the proof it
//! can), time away when the person is back. While the signal cannot be trusted
//! the stretches are dropped and pacing runs as usual.
//!
//! A connected calendar's busy time counts as away whatever Windows says,
//! unless the user types or clicks in PADE during it; outside it Windows alone
//! decides. How much of that time Windows saw them at the computer is learned,
//! for the prediction of the events ahead.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use user_presence::{PresenceSignal, SessionLock, UserActivity};

use crate::presence::book::{by_hour, EpochHour, EventHabit, HourBook};
use crate::presence::busy::BusyTimes;
use crate::presence::clock::Moment;
use crate::presence::forecast::{forecast, Forecast, Live, Sources};
use crate::presence::habit::Habit;

/// Reporting present this long, PADE running, without one inactive period means
/// Windows is not going to report one.
const NEVER_AWAY_AFTER: Duration = Duration::from_hours(24);
/// How long Windows has to notice input before saying inactive counts against
/// it: the input and the notification race on the way back.
const INPUT_SETTLE: Duration = Duration::from_secs(5);
/// Why Windows' signal is not believed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Distrust {
    /// The notifications could not be set up.
    NotRegistered,
    /// No value has arrived.
    NoSignal,
    /// A day of PADE running without one inactive period.
    NeverAway,
    /// Windows said inactive while the user was using PADE.
    Contradicted,
}

/// What a window is told.
/// What a window is told, the same shape whatever can be known.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PresenceReading {
    /// `None` while nothing says whether the user is here.
    pub(crate) is_present: Option<bool>,
    /// Why Windows' signal is not used right now.
    pub(crate) distrust: Option<Distrust>,
    #[serde(flatten)]
    pub(crate) forecast: Forecast,
}

type Stretch = BTreeMap<EpochHour, Duration>;

/// What outlives a restart.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Memory {
    book: HourBook,
    /// Time at the computer not yet proven by an inactive period.
    pending_present: Stretch,
    /// Time away not yet ended by a return.
    pending_away: Stretch,
    /// How long Windows has said present since it last said anything else.
    unproven: Duration,
    events: EventHabit,
    /// The calendar-busy parts of the two pending stretches.
    pending_event_present: Duration,
    pending_event_away: Duration,
}

#[derive(Debug)]
pub(crate) struct Tracker {
    memory: Memory,
    is_registered: bool,
    activity: Option<UserActivity>,
    is_locked: bool,
    /// When input arrived while Windows said inactive, in awake time.
    input_while_away: Option<Duration>,
    is_contradicted: bool,
    breaks: u64,
    last: Option<Moment>,
    busy: BusyTimes,
    /// The user used PADE during the event under way.
    is_here_in_event: bool,
    /// Since when, on the wall clock, Windows has said anything but present.
    away_since: Option<Duration>,
}

impl Tracker {
    pub(crate) fn new(memory: Memory) -> Self {
        Self {
            memory,
            is_registered: true,
            activity: None,
            is_locked: false,
            input_while_away: None,
            is_contradicted: false,
            breaks: 0,
            last: None,
            busy: BusyTimes::default(),
            is_here_in_event: false,
            away_since: None,
        }
    }

    /// The calendar's busy time from here on; the time so far is added up under
    /// what held before.
    pub(crate) fn set_busy(&mut self, busy: BusyTimes, now: Moment) {
        self.advance(now);
        let is_free = !busy.contains(now.wall);
        if is_free {
            self.is_here_in_event = false;
        }
        self.busy = busy;
    }

    pub(crate) fn busy(&self) -> &BusyTimes {
        &self.busy
    }

    pub(crate) fn memory(&self) -> &Memory {
        &self.memory
    }

    /// The notifications could not be set up.
    pub(crate) fn fail_registration(&mut self) {
        self.is_registered = false;
    }

    fn is_present(&self) -> bool {
        self.activity == Some(UserActivity::Present) && !self.is_locked
    }

    fn is_windows_away(&self) -> bool {
        matches!(
            self.activity,
            Some(UserActivity::Inactive | UserActivity::NotPresent)
        )
    }

    fn distrust(&self) -> Option<Distrust> {
        if !self.is_registered {
            return Some(Distrust::NotRegistered);
        }
        if self.activity.is_none() {
            return Some(Distrust::NoSignal);
        }
        if self.is_contradicted {
            return Some(Distrust::Contradicted);
        }
        (self.memory.unproven >= NEVER_AWAY_AFTER).then_some(Distrust::NeverAway)
    }

    fn drop_pending(&mut self) {
        self.memory.pending_present.clear();
        self.memory.pending_away.clear();
        self.memory.pending_event_present = Duration::ZERO;
        self.memory.pending_event_away = Duration::ZERO;
    }

    fn judge_input(&mut self, now: Moment) {
        let is_unanswered = self
            .input_while_away
            .is_some_and(|since| now.awake.saturating_sub(since) >= INPUT_SETTLE);
        if is_unanswered {
            self.input_while_away = None;
            self.is_contradicted = true;
            self.drop_pending();
        }
    }

    /// Add up the time since the last look under what held through it. The
    /// shorter of the two clocks counts, so neither sleep nor a clock change
    /// adds time.
    pub(crate) fn advance(&mut self, now: Moment) {
        self.judge_input(now);
        let is_free = !self.busy.contains(now.wall);
        if is_free {
            self.is_here_in_event = false;
        }
        let Some(last) = self.last.replace(now) else {
            return;
        };
        let has_slept = now.has_slept_since(last);
        if has_slept {
            self.breaks = self.breaks.saturating_add(1);
            self.is_here_in_event = false;
        }
        let is_unbelievable =
            !self.is_registered || self.activity.is_none() || self.is_contradicted;
        if is_unbelievable {
            return;
        }

        let span = now
            .awake
            .saturating_sub(last.awake)
            .min(now.wall.saturating_sub(last.wall));
        let is_reported_present = self.activity == Some(UserActivity::Present);
        if is_reported_present {
            self.memory.unproven = self.memory.unproven.saturating_add(span);
        }
        let is_never_away = self.memory.unproven >= NEVER_AWAY_AFTER;
        if is_never_away {
            self.drop_pending();
            return;
        }

        let in_events = self.busy.within(last.wall, span);
        let (stretch, event_stretch) = if self.is_present() {
            (
                &mut self.memory.pending_present,
                &mut self.memory.pending_event_present,
            )
        } else {
            (
                &mut self.memory.pending_away,
                &mut self.memory.pending_event_away,
            )
        };
        *event_stretch = event_stretch.saturating_add(in_events);
        for (hour, part) in by_hour(last.wall, span) {
            *stretch.entry(hour).or_default() += part;
        }
    }

    fn learn(&mut self, is_present: bool, now: Moment) {
        let (stretch, event_stretch) = if is_present {
            (
                &mut self.memory.pending_present,
                &mut self.memory.pending_event_present,
            )
        } else {
            (
                &mut self.memory.pending_away,
                &mut self.memory.pending_event_away,
            )
        };
        let in_events = std::mem::take(event_stretch);
        if !in_events.is_zero() {
            self.memory.events.learn(now.wall, in_events, is_present);
        }
        for (hour, span) in std::mem::take(stretch) {
            self.memory.book.learn(hour, span, is_present);
        }
    }

    /// How often the user has been away since PADE started - asleep, locked or
    /// inactive. Unchanged between two moments means none came between.
    pub(crate) fn breaks(&mut self, now: Moment) -> u64 {
        self.advance(now);
        self.breaks
    }

    pub(crate) fn signal(&mut self, signal: PresenceSignal, now: Moment) {
        self.advance(now);
        let is_leaving = matches!(
            signal,
            PresenceSignal::Lock(SessionLock::Locked)
                | PresenceSignal::Activity(UserActivity::Inactive | UserActivity::NotPresent)
        );
        if is_leaving {
            self.breaks = self.breaks.saturating_add(1);
            self.is_here_in_event = false;
        }
        match signal {
            PresenceSignal::Lock(lock) => self.is_locked = lock == SessionLock::Locked,
            PresenceSignal::Activity(UserActivity::Present) => {
                self.activity = Some(UserActivity::Present);
                self.input_while_away = None;
                self.is_contradicted = false;
            }
            PresenceSignal::Activity(activity) => {
                self.activity = Some(activity);
                self.memory.unproven = Duration::ZERO;
                self.learn(true, now);
            }
        }
        if self.is_present() {
            self.away_since = None;
            self.learn(false, now);
        } else {
            self.away_since.get_or_insert(now.wall);
        }
    }

    /// What is known of the user right now: PADE's own use during an event, else
    /// Windows' verdict while it is believed.
    fn live(&self, is_in_event: bool, is_trusted: bool, now: Duration) -> Option<Live> {
        let is_here_in_event = is_in_event && self.is_here_in_event;
        if is_here_in_event {
            return Some(Live::Present);
        }
        if !is_trusted {
            return None;
        }
        if !self.is_present() {
            let lasted = self
                .away_since
                .map_or(Duration::ZERO, |since| now.saturating_sub(since));
            return Some(Live::Away { lasted });
        }

        // Windows seeing them here says nothing against an event, which counts
        // as away unless PADE itself is used.
        (!is_in_event).then_some(Live::Present)
    }

    /// The user typed or clicked in PADE.
    pub(crate) fn note_input(&mut self, now: Moment) {
        self.advance(now);
        let is_in_event = self.busy.contains(now.wall);
        if is_in_event {
            self.is_here_in_event = true;
        }
        let is_news = self.is_windows_away() && !self.is_contradicted;
        if is_news {
            self.input_while_away.get_or_insert(now.awake);
        }
    }

    pub(crate) fn reading(
        &mut self,
        until: Duration,
        history: Option<&dyn Habit>,
        now: Moment,
    ) -> PresenceReading {
        self.advance(now);
        let is_in_event = self.busy.contains(now.wall);
        let distrust = self.distrust();
        let is_present = if is_in_event {
            Some(self.is_here_in_event)
        } else {
            distrust.is_none().then(|| self.is_present())
        };
        // The learned hours come from the signal, so they go with it; Windows'
        // history is a source of its own.
        let learned: Option<&dyn Habit> = distrust.is_none().then_some(&self.memory.book);
        let habits: Vec<&dyn Habit> = learned.into_iter().chain(history).collect();
        let sources = Sources {
            calendar: &self.busy,
            event_present_share: self.memory.events.present_share(now.wall),
            habits: &habits,
            live: self.live(is_in_event, distrust.is_none(), now.wall),
        };
        PresenceReading {
            is_present,
            distrust,
            forecast: forecast(sources, now.wall, until),
        }
    }
}

#[cfg(test)]
mod event_tests;
#[cfg(test)]
mod tests;
