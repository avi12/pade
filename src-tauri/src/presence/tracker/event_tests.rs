//! What a connected calendar changes, and what it leaves to Windows.

use crate::presence::busy::BusyInterval;
use crate::presence::clock::Moment;
use crate::presence::tracker::*;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_hours(1);
const START: Duration = Duration::from_hours(2_900 * 7 * 24);
const BOOT: Duration = Duration::from_secs(1_000);
const TOLERANCE: f64 = 1e-9;
/// Past every event here.
const RESET: Duration = Duration::from_hours(3);
/// Minutes into an event, in the order a test steps through them.
const SECOND: u32 = 2;
const THIRD: u32 = 3;
const FOURTH: u32 = 4;
const FIFTH: u32 = 5;
const SIXTH: u32 = 6;
/// One hour here over two observed and the one assumed away.
const ONE_OF_THREE_HOURS: f64 = 1.0 / 3.0;

const PRESENT: PresenceSignal = PresenceSignal::Activity(UserActivity::Present);
const INACTIVE: PresenceSignal = PresenceSignal::Activity(UserActivity::Inactive);

fn moment(elapsed: Duration) -> Moment {
    Moment {
        wall: START + elapsed,
        awake: BOOT + elapsed,
    }
}

/// An event from the first hour to the second.
fn event() -> BusyTimes {
    BusyTimes::new(vec![BusyInterval {
        start: START + HOUR,
        end: START + HOUR * 2,
    }])
}

fn with_event(signal: PresenceSignal) -> Tracker {
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(signal, moment(Duration::ZERO));
    tracker.set_busy(event(), moment(Duration::ZERO));
    tracker
}

fn is_present_at(tracker: &mut Tracker, elapsed: Duration) -> Option<bool> {
    tracker
        .reading(START + elapsed, None, moment(elapsed))
        .is_present
}

#[test]
fn an_event_is_away_whatever_windows_says_and_windows_decides_around_it() {
    let mut tracker = with_event(PRESENT);
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(true));
    assert_eq!(is_present_at(&mut tracker, HOUR + MINUTE), Some(false));
    assert_eq!(is_present_at(&mut tracker, HOUR * 2), Some(true));
}

#[test]
fn the_reading_foretells_the_calendar_whatever_windows_says() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.fail_registration();
    tracker.set_busy(event(), moment(Duration::ZERO));
    let mut starts = |until: Duration| {
        let reading = tracker.reading(START + until, None, moment(MINUTE));
        reading
            .forecast
            .absences
            .iter()
            .map(|absence| absence.start)
            .collect::<Vec<_>>()
    };
    assert_eq!(starts(HOUR * 3), vec![START + HOUR]);
    // Past the reset.
    assert_eq!(starts(HOUR).len(), 0);
}

#[test]
fn an_unforeseen_absence_is_believed_more_the_longer_it_lasts() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(PRESENT, moment(Duration::ZERO));
    tracker.signal(INACTIVE, moment(MINUTE));
    let mut believed = |elapsed: Duration| {
        tracker
            .reading(START + RESET, None, moment(elapsed))
            .forecast
            .absences
            .first()
            .map_or(0.0, |absence| absence.confidence.get())
    };
    let soon = believed(MINUTE * 2);
    assert!(soon > 0.0 && soon < believed(HOUR));
    tracker.signal(PRESENT, moment(HOUR));
    let back = tracker.reading(START + RESET, None, moment(HOUR + MINUTE));
    assert_eq!(back.forecast.absences.len(), 0);
}

#[test]
fn an_event_is_away_while_the_signal_is_untrusted() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.fail_registration();
    tracker.set_busy(event(), moment(Duration::ZERO));
    assert_eq!(is_present_at(&mut tracker, MINUTE), None);
    assert_eq!(is_present_at(&mut tracker, HOUR + MINUTE), Some(false));
    assert_eq!(is_present_at(&mut tracker, HOUR * 2), None);
}

#[test]
fn input_during_an_event_means_here_until_windows_says_inactive() {
    let mut tracker = with_event(PRESENT);
    tracker.note_input(moment(HOUR + MINUTE));
    assert_eq!(
        is_present_at(&mut tracker, HOUR + MINUTE * SECOND),
        Some(true)
    );
    tracker.signal(INACTIVE, moment(HOUR + MINUTE * THIRD));
    assert_eq!(
        is_present_at(&mut tracker, HOUR + MINUTE * FOURTH),
        Some(false)
    );
    tracker.signal(PRESENT, moment(HOUR + MINUTE * FIFTH));
    assert_eq!(
        is_present_at(&mut tracker, HOUR + MINUTE * SIXTH),
        Some(false)
    );
}

#[test]
fn input_before_an_event_says_nothing_about_it() {
    let mut tracker = with_event(PRESENT);
    tracker.note_input(moment(MINUTE));
    assert_eq!(is_present_at(&mut tracker, HOUR + MINUTE), Some(false));
}

#[test]
fn disconnecting_leaves_windows_alone_deciding() {
    let mut tracker = with_event(PRESENT);
    tracker.set_busy(BusyTimes::default(), moment(HOUR + MINUTE));
    assert_eq!(
        is_present_at(&mut tracker, HOUR + MINUTE * SECOND),
        Some(true)
    );
}

#[test]
fn event_time_is_learned_as_windows_saw_it_once_proven() {
    let mut tracker = with_event(INACTIVE);
    tracker.advance(moment(HOUR * 2));
    assert!(tracker.memory.events.present_share(START).abs() < TOLERANCE);
    // Back from the event: the time away is proven.
    tracker.signal(PRESENT, moment(HOUR * 2));
    assert_eq!(tracker.memory.pending_event_away, Duration::ZERO);

    tracker.set_busy(
        BusyTimes::new(vec![BusyInterval {
            start: START + HOUR * 2,
            end: START + HOUR * THIRD,
        }]),
        moment(HOUR * 2),
    );
    tracker.signal(INACTIVE, moment(HOUR * THIRD));
    // An hour away and an hour here, over the assumed hour away.
    let share = tracker.memory.events.present_share(START);
    assert!((share - ONE_OF_THREE_HOURS).abs() < TOLERANCE);
}
