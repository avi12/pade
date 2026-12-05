//! The share of each hour of the week the person is at the computer, learned
//! with recent weeks weighing more. Presence only: nothing about what is done.
//!
//! Hours are counted in UTC, so a daylight saving change moves a habit by an
//! hour until the decay catches up with it.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::pacing::units::Fraction;
use crate::presence::busy::BusyTimes;

const SECONDS_PER_HOUR: u64 = 3600;
const HOURS_PER_WEEK: u64 = 7 * 24;
/// What a week's observations are worth a week later: half after two weeks.
const WEEKLY_DECAY: f64 = std::f64::consts::FRAC_1_SQRT_2;
/// The share assumed of an hour nothing is known about.
const PRIOR_SHARE: f64 = 0.33;
/// The share of a calendar event assumed spent at the computer until events
/// were observed: none, an event is time away.
const EVENT_PRIOR_SHARE: f64 = 0.0;
/// How many observed hours that assumption weighs as much as.
const PRIOR_HOURS: f64 = 1.0;
/// As far ahead as an expected share looks: past any weekly reset.
const LONGEST_LOOK_AHEAD: Duration = Duration::from_secs(8 * 24 * SECONDS_PER_HOUR);

/// An hour since the Unix epoch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct EpochHour(u64);

impl EpochHour {
    fn containing(time: Duration) -> Self {
        Self(time.as_secs() / SECONDS_PER_HOUR)
    }

    fn week(self) -> u64 {
        self.0 / HOURS_PER_WEEK
    }

    fn slot(self) -> u64 {
        self.0 % HOURS_PER_WEEK
    }
}

/// A span since the epoch, cut where the hours change.
pub(crate) fn by_hour(
    from: Duration,
    span: Duration,
) -> impl Iterator<Item = (EpochHour, Duration)> {
    let end = from.saturating_add(span);
    let mut start = from;
    std::iter::from_fn(move || {
        let is_done = start >= end;
        if is_done {
            return None;
        }

        let hour = start.as_secs() / SECONDS_PER_HOUR;
        let next = Duration::from_secs(hour.saturating_add(1).saturating_mul(SECONDS_PER_HOUR));
        let part = next.min(end).saturating_sub(start);
        start = next;
        Some((EpochHour(hour), part))
    })
}

/// What is known of one hour of the week, as of the week it was last added to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
struct Slot {
    present_hours: f64,
    observed_hours: f64,
    week: u64,
}

impl Slot {
    /// This slot as it weighs in `week`.
    fn aged_to(self, week: u64) -> Self {
        let weeks = u32::try_from(week.saturating_sub(self.week)).unwrap_or(u32::MAX);
        let weight = WEEKLY_DECAY.powf(f64::from(weeks));
        Self {
            present_hours: self.present_hours * weight,
            observed_hours: self.observed_hours * weight,
            week: week.max(self.week),
        }
    }

    /// Add `span`, spent at the computer or away from it, seen in `week`.
    fn add(&mut self, week: u64, span: Duration, is_present: bool) {
        *self = self.aged_to(week);
        let hours = span.as_secs_f64() / Duration::from_secs(SECONDS_PER_HOUR).as_secs_f64();
        self.observed_hours += hours;
        if is_present {
            self.present_hours += hours;
        }
    }

    /// The share spent at the computer: what was learned, blended with the
    /// assumption by how much was learned.
    fn share(self, week: u64, prior: f64) -> f64 {
        let known = self.aged_to(week);
        (known.present_hours + prior * PRIOR_HOURS) / (known.observed_hours + PRIOR_HOURS)
    }
}

/// How much of the user's calendar events they spend at the computer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct EventHabit(Slot);

impl EventHabit {
    /// Add `span` of event time ending at `now`.
    pub(crate) fn learn(&mut self, now: Duration, span: Duration, is_present: bool) {
        self.0
            .add(EpochHour::containing(now).week(), span, is_present);
    }

    /// The share of an event the user is expected at the computer.
    pub(crate) fn present_share(self, now: Duration) -> f64 {
        self.0
            .share(EpochHour::containing(now).week(), EVENT_PRIOR_SHARE)
    }
}

/// The calendar's say about the time ahead: when it is busy, and the share of
/// that time the user is expected at the computer.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Events<'calendar> {
    pub(crate) busy: &'calendar BusyTimes,
    pub(crate) present_share: f64,
}

/// Every hour of the week something is known of.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct HourBook {
    slots: BTreeMap<u64, Slot>,
}

impl HourBook {
    /// Add `span` of one hour, spent at the computer or away from it.
    pub(crate) fn learn(&mut self, hour: EpochHour, span: Duration, is_present: bool) {
        self.slots
            .entry(hour.slot())
            .or_default()
            .add(hour.week(), span, is_present);
    }

    /// The share of `hour` the person is expected at the computer outside
    /// calendar events.
    fn share_of(&self, hour: EpochHour) -> f64 {
        self.slots
            .get(&hour.slot())
            .copied()
            .unwrap_or_default()
            .share(hour.week(), PRIOR_SHARE)
    }

    /// The expected share of the time between `from` and `until` spent at the
    /// computer, calendar events counting by their own share and every other
    /// time by its hour's; the share right now once `until` is behind.
    pub(crate) fn expected_share(
        &self,
        from: Duration,
        until: Duration,
        events: Events<'_>,
    ) -> Fraction {
        let span = until.saturating_sub(from).min(LONGEST_LOOK_AHEAD);
        if span.is_zero() {
            let is_in_event = events.busy.contains(from);
            return Fraction::new(if is_in_event {
                events.present_share
            } else {
                self.share_of(EpochHour::containing(from))
            });
        }

        let mut weighted = 0.0;
        let mut start = from;
        for (hour, part) in by_hour(from, span) {
            let in_events = events.busy.within(start, part);
            weighted += self.share_of(hour) * part.saturating_sub(in_events).as_secs_f64()
                + events.present_share * in_events.as_secs_f64();
            start = start.saturating_add(part);
        }

        Fraction::new(weighted / span.as_secs_f64())
    }
}

#[cfg(test)]
mod tests {
    use crate::presence::book::*;
    use crate::presence::busy::BusyInterval;

    const HOUR: Duration = Duration::from_secs(SECONDS_PER_HOUR);
    const WEEK: Duration = Duration::from_secs(HOURS_PER_WEEK * SECONDS_PER_HOUR);
    const START: Duration = Duration::from_secs(2_900 * HOURS_PER_WEEK * SECONDS_PER_HOUR);
    const TOLERANCE: f64 = 1e-9;
    const MANY_WEEKS: u32 = 6;

    fn hour_at(time: Duration) -> EpochHour {
        EpochHour(time.as_secs() / SECONDS_PER_HOUR)
    }

    fn without_events(book: &HourBook, from: Duration, until: Duration) -> f64 {
        let events = Events {
            busy: &BusyTimes::default(),
            present_share: EVENT_PRIOR_SHARE,
        };
        book.expected_share(from, until, events).get()
    }

    fn share(book: &HourBook, from: Duration) -> f64 {
        without_events(book, from, from + HOUR)
    }

    #[test]
    fn an_unknown_hour_is_the_assumption() {
        assert!((share(&HourBook::default(), START) - PRIOR_SHARE).abs() < TOLERANCE);
    }

    #[test]
    fn learning_blends_with_the_assumption() {
        let mut book = HourBook::default();
        book.learn(hour_at(START), HOUR, true);
        let expected = f64::midpoint(1.0, PRIOR_SHARE);
        assert!((share(&book, START) - expected).abs() < TOLERANCE);
    }

    #[test]
    fn recent_weeks_weigh_more() {
        let mut book = HourBook::default();
        let mut time = START;
        for _ in 0..MANY_WEEKS {
            book.learn(hour_at(time), HOUR, false);
            time += WEEK;
        }
        for _ in 0..MANY_WEEKS {
            book.learn(hour_at(time), HOUR, true);
            time += WEEK;
        }
        assert!(share(&book, time) > 0.5);
    }

    #[test]
    fn a_span_is_cut_at_the_hours() {
        let parts: Vec<_> = by_hour(START + HOUR / 2, HOUR).collect();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts.iter().map(|(_, part)| *part).sum::<Duration>(), HOUR);
    }

    #[test]
    fn the_expected_share_weighs_each_hour_by_its_time() {
        let mut book = HourBook::default();
        book.learn(hour_at(START), HOUR, true);
        let both = without_events(&book, START, START + HOUR * 2);
        let expected = f64::midpoint(share(&book, START), PRIOR_SHARE);
        assert!((both - expected).abs() < TOLERANCE);
    }

    #[test]
    fn an_event_ahead_counts_by_its_own_share_and_the_rest_by_the_hours() {
        let busy = BusyTimes::new(vec![BusyInterval {
            start: START + HOUR / 2,
            end: START + HOUR,
        }]);
        let present_share = EVENT_PRIOR_SHARE;
        let events = Events {
            busy: &busy,
            present_share,
        };
        let expected = f64::midpoint(PRIOR_SHARE, present_share);
        let ahead = HourBook::default()
            .expected_share(START, START + HOUR, events)
            .get();
        assert!((ahead - expected).abs() < TOLERANCE);
    }

    #[test]
    fn events_are_time_away_until_some_were_observed() {
        let mut habit = EventHabit::default();
        assert!(habit.present_share(START).abs() < TOLERANCE);
        habit.learn(START, HOUR, true);
        assert!((habit.present_share(START) - 0.5).abs() < TOLERANCE);
        habit.learn(START, HOUR * 2, false);
        assert!((habit.present_share(START) - 0.25).abs() < TOLERANCE);
    }
}
