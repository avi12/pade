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
        .forecast
        .is_present
}

#[test]
fn windows_saying_here_beats_the_event_under_way() {
    let mut tracker = with_event(PRESENT);
    let reading = tracker.reading(START + RESET, None, moment(HOUR + MINUTE));
    assert_eq!(reading.forecast.is_present, Some(true));
    assert_eq!(reading.forecast.absences.len(), 0);
}

#[test]
fn an_event_ahead_is_foretold_while_windows_says_here() {
    let mut tracker = with_event(PRESENT);
    let reading = tracker.reading(START + RESET, None, moment(MINUTE));
    let starts: Vec<_> = reading
        .forecast
        .absences
        .iter()
        .map(|absence| absence.start)
        .collect();
    assert_eq!(starts, vec![START + HOUR]);
}

#[test]
fn windows_away_in_an_event_is_away() {
    let mut tracker = with_event(INACTIVE);
    assert_eq!(is_present_at(&mut tracker, HOUR + MINUTE), Some(false));
}

#[test]
fn a_locked_pc_is_away_whatever_else_says() {
    let mut tracker = with_event(PRESENT);
    tracker.signal(PresenceSignal::Lock(SessionLock::Locked), moment(HOUR));
    tracker.note_activity_signs(true, moment(HOUR + MINUTE));
    assert_eq!(is_present_at(&mut tracker, HOUR + MINUTE), Some(false));
}

#[test]
fn a_locked_pc_is_away_even_while_the_signal_is_untrusted() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.fail_registration();
    tracker.signal(
        PresenceSignal::Lock(SessionLock::Locked),
        moment(Duration::ZERO),
    );
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(false));
}

#[test]
fn an_activity_sign_means_here_in_an_event_and_past_its_end() {
    let mut tracker = with_event(INACTIVE);
    for elapsed in [HOUR + MINUTE, HOUR * 2 + MINUTE] {
        tracker.note_activity_signs(true, moment(elapsed));
        let reading = tracker.reading(START + RESET, None, moment(elapsed));
        assert_eq!(reading.forecast.is_present, Some(true));
        assert_eq!(reading.forecast.absences.len(), 0);
    }
}

#[test]
fn leaving_after_a_call_starts_from_nothing_and_returning_drops_it() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(INACTIVE, moment(Duration::ZERO));
    tracker.note_activity_signs(true, moment(MINUTE));
    tracker.note_activity_signs(false, moment(HOUR));
    let mut believed = |elapsed: Duration| {
        let reading = tracker.reading(START + RESET, None, moment(elapsed));
        let first = reading.forecast.absences.first();
        first.map_or(0.0, |absence| absence.confidence.get())
    };
    assert!(believed(HOUR).abs() < TOLERANCE);
    let soon = believed(HOUR + MINUTE);
    assert!(soon > 0.0 && soon < believed(HOUR + MINUTE * SIXTH));
    tracker.signal(PRESENT, moment(HOUR * 2));
    assert_eq!(is_present_at(&mut tracker, HOUR * 2), Some(true));
}

#[test]
fn the_whole_pcs_presence_counts_once_it_has_been_seen_to_change() {
    const MACHINE_PRESENT: PresenceSignal = PresenceSignal::MachineActivity(UserActivity::Present);
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(INACTIVE, moment(Duration::ZERO));
    tracker.signal(MACHINE_PRESENT, moment(Duration::ZERO));
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(false));
    let machine_inactive = PresenceSignal::MachineActivity(UserActivity::Inactive);
    tracker.signal(machine_inactive, moment(MINUTE));
    tracker.signal(MACHINE_PRESENT, moment(MINUTE));
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(true));
}

#[test]
fn an_untrusted_signal_leaves_activity_signs_unheard() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.fail_registration();
    tracker.note_activity_signs(true, moment(MINUTE));
    assert_eq!(is_present_at(&mut tracker, MINUTE), None);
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
    let mut tracker = with_event(INACTIVE);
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
}

#[test]
fn input_before_an_event_says_nothing_about_it() {
    let mut tracker = with_event(INACTIVE);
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
