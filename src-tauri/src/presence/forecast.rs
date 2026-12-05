//! The one place the sources of "when will the user be away" are merged: the
//! calendar's long busy stretches, which are known, and otherwise the learned
//! hours of the week. Each absence carries how much it is believed. A source
//! that is missing or distrusted just contributes nothing.

use std::time::Duration;

use serde::{Serialize, Serializer};

use crate::pacing::units::Fraction;
use crate::presence::book::{by_hour, HourBook};
use crate::presence::busy::BusyTimes;
use crate::util::whole_milliseconds;

/// As far ahead as a forecast looks: past any weekly reset.
const LONGEST_LOOK_AHEAD: Duration = Duration::from_hours(8 * 24);

/// Which source foretold an absence - for the card's wording only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AbsenceSource {
    Calendar,
    Habit,
}

fn as_milliseconds<S: Serializer>(time: &Duration, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_u64(whole_milliseconds(*time))
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub(crate) struct Absence {
    #[serde(serialize_with = "as_milliseconds")]
    pub(crate) start: Duration,
    #[serde(serialize_with = "as_milliseconds")]
    pub(crate) end: Duration,
    /// How much it is believed the user will be away through it.
    pub(crate) confidence: Fraction,
    pub(crate) source: AbsenceSource,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Forecast {
    /// In order, none overlapping.
    pub(crate) absences: Vec<Absence>,
    /// The share of the time outside them the user is assumed away without it
    /// being foreseeable.
    pub(crate) unplanned_away_share: Fraction,
}

/// What each source has to say; an absent one is empty.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Sources<'source> {
    /// Calendar stretches long enough to plan around.
    pub(crate) planned: &'source BusyTimes,
    /// The calendar's other busy time.
    pub(crate) short: &'source BusyTimes,
    /// The share of calendar time the user is expected at the computer.
    pub(crate) event_present_share: f64,
    /// The learned hours, while Windows' signal is believed.
    pub(crate) habit: Option<&'source HourBook>,
}

/// The parts of `from..until` that `busy` leaves free.
fn free_parts(busy: &[&BusyTimes], from: Duration, until: Duration) -> Vec<(Duration, Duration)> {
    let mut taken: Vec<_> = busy
        .iter()
        .flat_map(|times| times.between(from, until))
        .collect();
    taken.sort_by_key(|interval| interval.start);
    let mut parts = Vec::new();
    let mut start = from;
    for interval in taken {
        let is_free_before = interval.start > start;
        if is_free_before {
            parts.push((start, interval.start.min(until)));
        }
        start = start.max(interval.end);
    }
    let is_free_after = start < until;
    if is_free_after {
        parts.push((start, until));
    }
    parts
}

/// Merge the sources over the time from `from` to `until`. Within a calendar
/// stretch the calendar speaks; elsewhere the habit does.
pub(crate) fn forecast(sources: Sources<'_>, from: Duration, until: Duration) -> Forecast {
    let until = until.min(from.saturating_add(LONGEST_LOOK_AHEAD));
    let event_away = 1.0 - sources.event_present_share;
    let mut absences: Vec<Absence> = sources
        .planned
        .between(from, until)
        .into_iter()
        .map(|interval| Absence {
            start: interval.start,
            end: interval.end,
            confidence: Fraction::new(event_away),
            source: AbsenceSource::Calendar,
        })
        .collect();

    let mut unplanned = 0.0;
    let mut counted = Duration::ZERO;
    for (start, end) in free_parts(&[sources.planned], from, until) {
        let short = sources.short.within(start, end.saturating_sub(start));
        unplanned += event_away * short.as_secs_f64();
        counted = counted.saturating_add(short);
    }

    let unlearned = HourBook::default();
    let habit = sources.habit.unwrap_or(&unlearned);
    for (free_start, free_end) in free_parts(&[sources.planned, sources.short], from, until) {
        let mut start = free_start;
        for (hour, part) in by_hour(free_start, free_end.saturating_sub(free_start)) {
            let away = habit.away(hour);
            unplanned += away.assumed * part.as_secs_f64();
            counted = counted.saturating_add(part);
            let end = start.saturating_add(part);
            let was_seen_away = away.learned > 0.0;
            if was_seen_away {
                absences.push(Absence {
                    start,
                    end,
                    confidence: Fraction::new(away.learned),
                    source: AbsenceSource::Habit,
                });
            }
            start = end;
        }
    }

    absences.sort_by_key(|absence| absence.start);
    let share = if counted.is_zero() {
        0.0
    } else {
        unplanned / counted.as_secs_f64()
    };
    Forecast {
        absences,
        unplanned_away_share: Fraction::new(share),
    }
}

#[cfg(test)]
mod tests;
