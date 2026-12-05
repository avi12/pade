//! The one place the sources of "when is the user away" are merged: the
//! calendar's busy stretches, which are known, otherwise the habit of the week
//! from whichever sources of it there are (`habit` combines them), and what the
//! live signal says of the moment. Each absence carries how much it is
//! believed. A source that is missing or distrusted just contributes nothing.

use std::time::Duration;

use serde::{Serialize, Serializer};

use crate::pacing::units::Fraction;
use crate::presence::book::{by_quarter_hour, SLOT};
use crate::presence::busy::BusyTimes;
use crate::presence::habit::{combined, Evidence, Habit};
use crate::util::whole_milliseconds;

/// As far ahead as a forecast looks: past any weekly reset.
const LONGEST_LOOK_AHEAD: Duration = Duration::from_hours(8 * 24);

/// Which source foretold an absence - for the card's wording only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AbsenceSource {
    Calendar,
    Habit,
    WindowsHistory,
    /// Nothing foretold it: the user is away right now.
    Live,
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
pub(crate) struct Forecast {
    /// In order, none overlapping.
    pub(crate) absences: Vec<Absence>,
}

/// What is known of the user right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Live {
    Present,
    Away { lasted: Duration },
}

/// What each source has to say; an absent one is empty.
#[derive(Clone, Copy)]
pub(crate) struct Sources<'source> {
    pub(crate) calendar: &'source BusyTimes,
    /// The share of calendar time the user is expected at the computer.
    pub(crate) event_present_share: f64,
    /// The sources of the weekly habit there are.
    pub(crate) habits: &'source [&'source dyn Habit],
    pub(crate) live: Option<Live>,
}

/// The parts of `from..until` the calendar leaves free.
fn free_parts(busy: &BusyTimes, from: Duration, until: Duration) -> Vec<(Duration, Duration)> {
    let mut parts = Vec::new();
    let mut start = from;
    for interval in busy.between(from, until) {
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

fn is_under_way(absence: &Absence, now: Duration) -> bool {
    absence.start <= now && now < absence.end
}

/// Let the live signal speak of the moment. Present, whatever is under way is
/// not happening. Away, the next slot is believed away the more the longer it
/// has lasted, one slot of it counting as one observation - so a short break
/// barely changes anything, and nothing is guessed about when it ends.
fn correct(absences: &mut Vec<Absence>, live: Live, now: Duration) {
    let current = absences
        .iter()
        .position(|absence| is_under_way(absence, now));
    let foretold = current.map(|index| absences.remove(index));
    let Live::Away { lasted } = live else {
        return;
    };

    let slots = lasted.as_secs_f64() / SLOT.as_secs_f64();
    let seen = Evidence {
        observed: slots,
        away: slots,
    }
    .believed_away();
    let next_start = absences
        .iter()
        .map(|absence| absence.start)
        .filter(|&start| start > now)
        .min();
    let slot_end = now.saturating_add(SLOT);
    let (believed, source, end) = match foretold {
        Some(absence) => (
            absence.confidence.get(),
            absence.source,
            absence.end.min(slot_end),
        ),
        None => (
            0.0,
            AbsenceSource::Live,
            next_start.map_or(slot_end, |start| start.min(slot_end)),
        ),
    };
    let confidence = Fraction::new(believed + (1.0 - believed) * seen);
    let is_believed = confidence.get() > 0.0;
    if is_believed {
        absences.push(Absence {
            start: now,
            end,
            confidence,
            source,
        });
    }
    let rest = foretold.filter(|absence| absence.end > end);
    if let Some(absence) = rest {
        absences.push(Absence {
            start: end,
            ..absence
        });
    }
    absences.sort_by_key(|absence| absence.start);
}

/// Add `next`, as part of the last absence when it only carries that one on.
fn push_joined(absences: &mut Vec<Absence>, next: Absence) {
    match absences.last_mut() {
        Some(last)
            if last.end == next.start
                && last.source == next.source
                && last.confidence == next.confidence =>
        {
            last.end = next.end;
        }
        _ => absences.push(next),
    }
}

/// Merge the sources over the time from `from`, which is now, to `until`.
/// Within a calendar stretch the calendar speaks; elsewhere the habit does; the
/// live signal has the last word on the moment.
pub(crate) fn forecast(sources: Sources<'_>, from: Duration, until: Duration) -> Forecast {
    let until = until.min(from.saturating_add(LONGEST_LOOK_AHEAD));
    let event_away = Fraction::new(1.0 - sources.event_present_share);
    let mut absences: Vec<Absence> = sources
        .calendar
        .between(from, until)
        .into_iter()
        .map(|interval| Absence {
            start: interval.start,
            end: interval.end,
            confidence: event_away,
            source: AbsenceSource::Calendar,
        })
        .collect();

    for (free_start, free_end) in free_parts(sources.calendar, from, until) {
        for (start, part) in by_quarter_hour(free_start, free_end.saturating_sub(free_start)) {
            let (evidence, source) = combined(sources.habits, start);
            let learned = evidence.believed_away();
            let was_seen_away = learned > 0.0;
            if was_seen_away {
                let absence = Absence {
                    start,
                    end: start.saturating_add(part),
                    confidence: Fraction::new(learned),
                    source,
                };
                push_joined(&mut absences, absence);
            }
        }
    }

    absences.sort_by_key(|absence| absence.start);
    if let Some(live) = sources.live {
        correct(&mut absences, live, from);
    }
    Forecast { absences }
}

#[cfg(test)]
mod tests;
