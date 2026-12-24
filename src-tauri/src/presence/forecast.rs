//! The one place the sources of "when is the user away" are merged. Each source
//! says here, away with a confidence, or nothing, and they are asked in one
//! order: the checks Windows Update makes, use of PADE, Windows' presence of
//! this session, the calendar, then the habit of the week (`habit` combines its
//! sources). The first with an opinion decides. The first three read the moment
//! and the last two foretell any time; within each kind a later source only
//! stands in for a silent earlier one, and when the moment and the foretelling
//! agree on away, the belief is stronger than either. A source that is missing,
//! failing or distrusted says nothing.

use std::time::Duration;

use serde::{Serialize, Serializer};

use crate::pacing::math::units::Fraction;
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
#[serde(rename_all = "camelCase")]
pub(crate) struct Forecast {
    /// `None` while nothing says whether the user is here.
    pub(crate) is_present: Option<bool>,
    /// In order, none overlapping.
    pub(crate) absences: Vec<Absence>,
}

/// One source's belief that the user is away.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Away {
    pub(crate) confidence: Fraction,
    pub(crate) source: AbsenceSource,
}

/// What a source says of a time; one with nothing to say is `None`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Opinion {
    Here,
    Away(Away),
}

impl Opinion {
    /// What the moment says once the user has been away for `lasted`: believed
    /// the more the longer, one slot of it counting as one observation - so a
    /// short break barely changes anything, and nothing is guessed about when
    /// it ends.
    pub(crate) fn away_for(lasted: Duration) -> Self {
        let slots = lasted.as_secs_f64() / SLOT.as_secs_f64();
        let seen = Evidence {
            observed: slots,
            away: slots,
        };
        Self::Away(Away {
            confidence: Fraction::new(seen.believed_away()),
            source: AbsenceSource::Live,
        })
    }
}

/// The first of the sources, in their order, with something to say.
pub(crate) fn first_opinion(sources: impl IntoIterator<Item = Option<Opinion>>) -> Option<Opinion> {
    sources.into_iter().flatten().next()
}

/// The moment against what was foretold of it. The moment decides; a foretold
/// absence it agrees with only makes the belief stronger, and gives it its name.
fn resolve(live: Option<Opinion>, foretold: Option<Away>) -> Option<Opinion> {
    let Some(live) = live else {
        return foretold.map(Opinion::Away);
    };
    let (Opinion::Away(seen), Some(foretold)) = (live, foretold) else {
        return Some(live);
    };

    let believed = foretold.confidence.get();
    Some(Opinion::Away(Away {
        confidence: Fraction::new(believed + (1.0 - believed) * seen.confidence.get()),
        source: foretold.source,
    }))
}

/// What each source has to say; an absent one is empty.
#[derive(Clone, Copy)]
pub(crate) struct Sources<'source> {
    pub(crate) calendar: &'source BusyTimes,
    /// The share of calendar time the user is expected at the computer.
    pub(crate) event_present_share: f64,
    /// The sources of the weekly habit there are.
    pub(crate) habits: &'source [&'source dyn Habit],
    /// What the moment says.
    pub(crate) live: Option<Opinion>,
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

/// Let the moment speak. Here, whatever is under way is not happening; away, it
/// is believed for the next slot only; silent, what was foretold stands.
/// Returns whether the user is here, as far as anything says.
fn correct(absences: &mut Vec<Absence>, live: Option<Opinion>, now: Duration) -> Option<bool> {
    let current = absences
        .iter()
        .position(|absence| is_under_way(absence, now));
    let foretold = current.and_then(|index| absences.get(index).copied());
    let believed = foretold.map(|absence| Away {
        confidence: absence.confidence,
        source: absence.source,
    });
    let verdict = resolve(live, believed);
    let is_here = verdict.map(|opinion| opinion == Opinion::Here);
    if live.is_none() {
        return is_here;
    }

    if let Some(index) = current {
        absences.remove(index);
    }
    let Some(Opinion::Away(away)) = verdict else {
        return is_here;
    };

    let next_start = absences
        .iter()
        .map(|absence| absence.start)
        .filter(|&start| start > now)
        .min();
    let slot_end = now.saturating_add(SLOT);
    let end = match foretold {
        Some(absence) => absence.end.min(slot_end),
        None => next_start.map_or(slot_end, |start| start.min(slot_end)),
    };
    let is_believed = away.confidence.get() > 0.0;
    if is_believed {
        absences.push(Absence {
            start: now,
            end,
            confidence: away.confidence,
            source: away.source,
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
    is_here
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
/// moment is resolved against whichever spoke of it.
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
    let is_present = correct(&mut absences, sources.live, from);
    Forecast {
        is_present,
        absences,
    }
}

#[cfg(test)]
mod tests;
