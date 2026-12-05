use crate::presence::book::{by_hour, HourBook};
use crate::presence::busy::BusyInterval;
use crate::presence::forecast::*;
use crate::presence::habit::Habit;

const HOUR: Duration = Duration::from_hours(1);
const LOOK: Duration = Duration::from_hours(3);
const START: Duration = Duration::from_hours(2_900 * 7 * 24);
const TOLERANCE: f64 = 1e-9;
/// What an hour nothing is known about is assumed away.
const ASSUMED_AWAY: f64 = 0.67;

fn busy(start: Duration, end: Duration) -> BusyTimes {
    BusyTimes::new(vec![BusyInterval { start, end }])
}

/// A book that saw the user away through the second hour.
fn away_in_the_second_hour() -> HourBook {
    let mut book = HourBook::default();
    let hour = by_hour(START + HOUR, HOUR).next().expect("an hour").0;
    book.learn(hour, HOUR, false);
    book
}

fn over_three_hours(planned: &BusyTimes, habit: Option<&HourBook>) -> Forecast {
    let habits: Vec<&dyn Habit> = habit
        .into_iter()
        .map(|book| -> &dyn Habit { book })
        .collect();
    let sources = Sources {
        planned,
        short: &BusyTimes::default(),
        event_present_share: 0.0,
        habits: &habits,
    };
    forecast(sources, START, START + LOOK)
}

#[test]
fn no_source_foretells_nothing() {
    let nothing = over_three_hours(&BusyTimes::default(), None);
    assert_eq!(nothing.absences.len(), 0);
    assert!((nothing.unplanned_away_share.get() - ASSUMED_AWAY).abs() < TOLERANCE);
}

#[test]
fn what_the_hours_taught_is_believed_as_far_as_it_was_seen() {
    let book = away_in_the_second_hour();
    let habit = over_three_hours(&BusyTimes::default(), Some(&book));
    assert_eq!(habit.absences.len(), 1);
    let absence = habit.absences.first().expect("an absence");
    assert_eq!(absence.start, START + HOUR);
    assert_eq!(absence.source, AbsenceSource::Habit);
    // One hour seen away, against the one assumed.
    assert!((absence.confidence.get() - 0.5).abs() < TOLERANCE);
}

#[test]
fn the_calendar_speaks_for_its_own_stretch_and_the_hours_for_the_rest() {
    let book = away_in_the_second_hour();
    let planned = busy(START + HOUR / 2, START + HOUR + HOUR / 2);
    let both = over_three_hours(&planned, Some(&book));
    let sources: Vec<_> = both
        .absences
        .iter()
        .map(|absence| (absence.source, absence.start, absence.end))
        .collect();
    assert_eq!(
        sources,
        vec![
            (
                AbsenceSource::Calendar,
                START + HOUR / 2,
                START + HOUR + HOUR / 2
            ),
            (
                AbsenceSource::Habit,
                START + HOUR + HOUR / 2,
                START + HOUR * 2
            ),
        ]
    );
}
