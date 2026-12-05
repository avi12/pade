//! What Windows' signals add up to, and whether they can be believed. Pure: the
//! clock is a parameter.
//!
//! A stretch is learned only once it ends the way a working signal ends it: time
//! at the computer when Windows later says the user went inactive (the proof it
//! can), time away when the person is back. While the signal cannot be trusted
//! the stretches are dropped and pacing runs as usual.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use user_presence::{PresenceSignal, SessionLock, UserActivity};

use crate::pacing::units::Fraction;
use crate::presence::book::{by_hour, EpochHour, HourBook};

/// Reporting present this long, PADE running, without one inactive period means
/// Windows is not going to report one.
const NEVER_AWAY_AFTER: Duration = Duration::from_hours(24);
/// How long Windows has to notice input before saying inactive counts against
/// it: the input and the notification race on the way back.
const INPUT_SETTLE: Duration = Duration::from_secs(5);
/// The wall clock running this far past the awake clock between two looks is
/// sleep, not the two reads drifting apart.
const SLEEP_SLACK: Duration = Duration::from_secs(5);

/// Both clocks, read together.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Moment {
    /// Wall clock, since the Unix epoch.
    pub(crate) wall: Duration,
    /// Time the PC has been awake; sleep does not count.
    pub(crate) awake: Duration,
}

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
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(
    tag = "signal",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PresenceReading {
    Trusted {
        is_present: bool,
        expected_share: Fraction,
    },
    Fallback {
        reason: Distrust,
    },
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
        }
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
        let Some(last) = self.last.replace(now) else {
            return;
        };
        let slept = now
            .wall
            .saturating_sub(last.wall)
            .saturating_sub(now.awake.saturating_sub(last.awake));
        let has_slept = slept > SLEEP_SLACK;
        if has_slept {
            self.breaks = self.breaks.saturating_add(1);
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

        let stretch = if self.is_present() {
            &mut self.memory.pending_present
        } else {
            &mut self.memory.pending_away
        };
        for (hour, part) in by_hour(last.wall, span) {
            *stretch.entry(hour).or_default() += part;
        }
    }

    fn learn(&mut self, is_present: bool) {
        let stretch = if is_present {
            &mut self.memory.pending_present
        } else {
            &mut self.memory.pending_away
        };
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
                self.learn(true);
            }
        }
        if self.is_present() {
            self.learn(false);
        }
    }

    /// The user typed or clicked in PADE.
    pub(crate) fn note_input(&mut self, now: Moment) {
        self.advance(now);
        let is_news = self.is_windows_away() && !self.is_contradicted;
        if is_news {
            self.input_while_away.get_or_insert(now.awake);
        }
    }

    pub(crate) fn reading(&mut self, until: Duration, now: Moment) -> PresenceReading {
        self.advance(now);
        if let Some(reason) = self.distrust() {
            return PresenceReading::Fallback { reason };
        }

        PresenceReading::Trusted {
            is_present: self.is_present(),
            expected_share: self.memory.book.expected_share(now.wall, until),
        }
    }
}

#[cfg(test)]
mod tests;
