use crate::presence::book::{by_hour, HourBook, SLOT};
use crate::presence::busy::BusyInterval;
use crate::presence::forecast::*;
use crate::presence::habit::Habit;

const HOUR: Duration = Duration::from_hours(1);
const LOOK: Duration = Duration::from_hours(3);
const START: Duration = Duration::from_hours(2_900 * 7 * 24);
const TOLERANCE: f64 = 1e-9;
const MINUTE: Duration = Duration::from_secs(60);
const SHORT_MEETING: Duration = Duration::from_mins(5);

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

fn over_three_hours_live(
    calendar: &BusyTimes,
    habit: Option<&HourBook>,
    live: Option<Opinion>,
) -> Forecast {
    let habits: Vec<&dyn Habit> = habit
        .into_iter()
        .map(|book| -> &dyn Habit { book })
        .collect();
    let sources = Sources {
        calendar,
        event_present_share: 0.0,
        habits: &habits,
        live,
    };
    forecast(sources, START, START + LOOK)
}

fn over_three_hours(calendar: &BusyTimes, habit: Option<&HourBook>) -> Forecast {
    over_three_hours_live(calendar, habit, None)
}

/// What is believed of the moment after the user was away for `lasted`.
fn believed_after(lasted: Duration) -> f64 {
    let live = Some(Opinion::away_for(lasted));
    over_three_hours_live(&BusyTimes::default(), None, live)
        .absences
        .first()
        .map_or(0.0, |absence| absence.confidence.get())
}

#[test]
fn no_source_foretells_nothing() {
    let nothing = over_three_hours(&BusyTimes::default(), None);
    assert_eq!(nothing.absences.len(), 0);
}

#[test]
fn a_short_break_barely_counts_and_a_long_one_counts_nearly_fully() {
    assert!(believed_after(Duration::ZERO).abs() < TOLERANCE);
    assert!(believed_after(MINUTE) < 0.1);
    assert!((believed_after(SLOT) - 0.5).abs() < TOLERANCE);
    assert!(believed_after(SLOT * 9) >= 0.9 - TOLERANCE);
}

#[test]
fn a_live_absence_speaks_of_the_next_slot_only() {
    let live = Some(Opinion::away_for(SLOT));
    let away = over_three_hours_live(&BusyTimes::default(), None, live);
    let absence = away.absences.first().expect("an absence");
    assert_eq!(away.absences.len(), 1);
    assert_eq!(absence.source, AbsenceSource::Live);
    assert_eq!((absence.start, absence.end), (START, START + SLOT));
}

#[test]
fn being_here_drops_what_was_under_way_and_keeps_what_is_ahead() {
    let calendar = BusyTimes::new(vec![
        BusyInterval {
            start: START,
            end: START + MINUTE * 5,
        },
        BusyInterval {
            start: START + HOUR,
            end: START + HOUR * 2,
        },
    ]);
    let here = over_three_hours_live(&calendar, None, Some(Opinion::Here));
    let starts: Vec<_> = here.absences.iter().map(|absence| absence.start).collect();
    assert_eq!(starts, vec![START + HOUR]);
}

#[test]
fn a_meeting_of_any_length_is_foretold() {
    let calendar = busy(START + HOUR, START + HOUR + SHORT_MEETING);
    assert_eq!(over_three_hours(&calendar, None).absences.len(), 1);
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

const EVENT_PRESENT_SHARE: f64 = 0.5;

/// An event now and a book that saw this hour away, each believed by half, and
/// a quarter hour away at the moment.
fn confidence_now(has_event: bool, has_habit: bool, live: Option<Opinion>) -> Option<f64> {
    let event = busy(START, START + HOUR);
    let none = BusyTimes::default();
    let mut book = HourBook::default();
    let hour = by_hour(START, HOUR).next().expect("an hour").0;
    book.learn(hour, HOUR, false);
    let habits: Vec<&dyn Habit> = has_habit
        .then_some(&book)
        .into_iter()
        .map(|book| -> &dyn Habit { book })
        .collect();
    let sources = Sources {
        calendar: if has_event { &event } else { &none },
        event_present_share: EVENT_PRESENT_SHARE,
        habits: &habits,
        live,
    };
    let absences = forecast(sources, START, START + LOOK).absences;
    let first = absences.first().filter(|absence| absence.start == START);
    first.map(|absence| absence.confidence.get())
}

fn is_about(confidence: Option<f64>, expected: f64) -> bool {
    confidence.is_some_and(|confidence| (confidence - expected).abs() < TOLERANCE)
}

#[test]
fn the_moment_and_the_foretelling_agreeing_on_away_are_stronger_than_either() {
    let away = Some(Opinion::away_for(SLOT));
    assert!(is_about(confidence_now(false, false, away), 0.5));
    assert!(is_about(confidence_now(true, false, None), 0.5));
    assert!(is_about(confidence_now(true, false, away), 0.75));
    assert!(is_about(confidence_now(false, true, away), 0.75));
}

#[test]
fn each_source_silent_in_turn_leaves_the_others_speaking() {
    let away = Some(Opinion::away_for(SLOT));
    // The habit stands in for a silent calendar, and never adds to one.
    assert!(is_about(confidence_now(true, true, None), 0.5));
    assert!(is_about(confidence_now(false, true, None), 0.5));
    assert!(is_about(confidence_now(true, true, away), 0.75));
    assert_eq!(confidence_now(true, true, Some(Opinion::Here)), None);
}

#[test]
fn every_source_silent_is_no_information() {
    assert_eq!(confidence_now(false, false, None), None);
    let nothing = over_three_hours(&BusyTimes::default(), None);
    assert_eq!(nothing.is_present, None);
    assert_eq!(nothing.absences.len(), 0);
}

#[test]
fn the_first_source_with_an_opinion_is_the_one_heard() {
    let away = Opinion::away_for(SLOT);
    assert_eq!(
        first_opinion([None, Some(away), Some(Opinion::Here)]),
        Some(away)
    );
    assert_eq!(
        first_opinion([Some(Opinion::Here), Some(away)]),
        Some(Opinion::Here)
    );
    assert_eq!(first_opinion([None, None]), None);
}
