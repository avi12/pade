use crate::presence::clock::Moment;
use crate::presence::tracker::*;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_hours(1);
const START: Duration = Duration::from_hours(2_900 * 7 * 24);
const BOOT: Duration = Duration::from_secs(1_000);
const ALMOST_A_DAY: u32 = 23;
const SLEPT_HOURS: u32 = 8;
const WEEK: Duration = Duration::from_secs(WEEK_SECONDS);
const WEEK_SECONDS: u64 = 604_800;

const PRESENT: PresenceSignal = PresenceSignal::Activity(UserActivity::Present);
const INACTIVE: PresenceSignal = PresenceSignal::Activity(UserActivity::Inactive);
const LOCKED: PresenceSignal = PresenceSignal::Lock(SessionLock::Locked);
const UNLOCKED: PresenceSignal = PresenceSignal::Lock(SessionLock::Unlocked);

/// A PC awake the whole time.
fn moment(elapsed: Duration) -> Moment {
    Moment {
        wall: START + elapsed,
        awake: BOOT + elapsed,
    }
}

fn watching(signal: PresenceSignal) -> Tracker {
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(signal, moment(Duration::ZERO));
    tracker
}

fn read(tracker: &mut Tracker, elapsed: Duration) -> PresenceReading {
    tracker.reading(START + elapsed + HOUR, moment(elapsed))
}

fn reason_at(tracker: &mut Tracker, elapsed: Duration) -> Option<Distrust> {
    match read(tracker, elapsed) {
        PresenceReading::Fallback { reason } => Some(reason),
        PresenceReading::Trusted { .. } => None,
    }
}

fn is_present_at(tracker: &mut Tracker, elapsed: Duration) -> Option<bool> {
    match read(tracker, elapsed) {
        PresenceReading::Trusted { is_present, .. } => Some(is_present),
        PresenceReading::Fallback { .. } => None,
    }
}

/// What the book expects of the hour the test started in, a week on.
fn learned_share(tracker: &Tracker) -> f64 {
    let from = START + WEEK;
    let events = Events {
        busy: &BusyTimes::default(),
        present_share: 0.0,
    };
    tracker
        .memory
        .book
        .expected_share(from, from + HOUR, events)
        .get()
}

fn unlearned_share() -> f64 {
    learned_share(&Tracker::new(Memory::default()))
}

#[test]
fn a_refused_registration_falls_back() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.fail_registration();
    assert_eq!(
        reason_at(&mut tracker, MINUTE),
        Some(Distrust::NotRegistered)
    );
}

#[test]
fn no_value_yet_falls_back_and_learns_nothing() {
    let mut tracker = Tracker::new(Memory::default());
    tracker.signal(UNLOCKED, moment(Duration::ZERO));
    assert_eq!(reason_at(&mut tracker, HOUR), Some(Distrust::NoSignal));
    assert_eq!(tracker.memory, Memory::default());
}

#[test]
fn windows_says_present_or_away_and_a_lock_is_away() {
    let mut tracker = watching(PRESENT);
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(true));
    tracker.signal(LOCKED, moment(MINUTE));
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(false));
    tracker.signal(UNLOCKED, moment(MINUTE));
    tracker.signal(INACTIVE, moment(MINUTE));
    assert_eq!(is_present_at(&mut tracker, MINUTE), Some(false));
}

#[test]
fn time_at_the_computer_is_learned_once_an_inactive_period_follows() {
    let mut tracker = watching(PRESENT);
    tracker.advance(moment(HOUR));
    assert!((learned_share(&tracker) - unlearned_share()).abs() < f64::EPSILON);
    tracker.signal(INACTIVE, moment(HOUR));
    assert!(learned_share(&tracker) > unlearned_share());
}

#[test]
fn time_away_is_learned_on_the_return() {
    let mut tracker = watching(INACTIVE);
    tracker.advance(moment(HOUR));
    assert!((learned_share(&tracker) - unlearned_share()).abs() < f64::EPSILON);
    tracker.signal(PRESENT, moment(HOUR));
    assert!(learned_share(&tracker) < unlearned_share());
}

#[test]
fn sleep_counts_for_nothing() {
    let mut tracker = watching(INACTIVE);
    let woke = Moment {
        wall: START + HOUR * SLEPT_HOURS,
        awake: BOOT,
    };
    tracker.signal(PRESENT, woke);
    assert_eq!(tracker.memory, Memory::default());
}

#[test]
fn time_pade_was_not_running_counts_for_nothing() {
    let memory = watching(INACTIVE).memory;
    let mut restarted = Tracker::new(memory);
    restarted.signal(PRESENT, moment(HOUR * SLEPT_HOURS));
    assert_eq!(restarted.memory, Memory::default());
}

#[test]
fn input_while_windows_says_inactive_falls_back_and_learns_nothing() {
    let mut tracker = watching(INACTIVE);
    tracker.note_input(moment(HOUR));
    assert_eq!(
        reason_at(&mut tracker, HOUR + MINUTE),
        Some(Distrust::Contradicted)
    );
    tracker.advance(moment(HOUR * 2));
    assert_eq!(tracker.memory, Memory::default());
}

#[test]
fn input_windows_answers_at_once_is_no_contradiction() {
    let mut tracker = watching(INACTIVE);
    tracker.note_input(moment(HOUR));
    tracker.signal(PRESENT, moment(HOUR + Duration::from_secs(1)));
    assert_eq!(reason_at(&mut tracker, HOUR + MINUTE), None);
}

#[test]
fn a_contradicted_signal_is_trusted_again_once_windows_reports_present() {
    let mut tracker = watching(INACTIVE);
    tracker.note_input(moment(MINUTE));
    tracker.signal(PRESENT, moment(HOUR));
    assert_eq!(is_present_at(&mut tracker, HOUR), Some(true));
}

#[test]
fn a_day_present_without_an_inactive_period_falls_back_and_learns_nothing() {
    let mut tracker = watching(PRESENT);
    tracker.advance(moment(HOUR * ALMOST_A_DAY));
    assert_eq!(reason_at(&mut tracker, HOUR * ALMOST_A_DAY), None);
    assert_eq!(
        reason_at(&mut tracker, NEVER_AWAY_AFTER),
        Some(Distrust::NeverAway)
    );
    tracker.signal(INACTIVE, moment(NEVER_AWAY_AFTER + HOUR));
    assert_eq!(tracker.memory, Memory::default());
    assert_eq!(reason_at(&mut tracker, NEVER_AWAY_AFTER + HOUR), None);
}

#[test]
fn leaving_and_sleeping_break_a_gap_and_returning_does_not() {
    let mut tracker = watching(PRESENT);
    tracker.signal(PRESENT, moment(MINUTE));
    assert_eq!(tracker.breaks(moment(MINUTE)), 0);
    tracker.signal(LOCKED, moment(MINUTE));
    tracker.signal(UNLOCKED, moment(MINUTE));
    tracker.signal(INACTIVE, moment(MINUTE));
    assert_eq!(tracker.breaks(moment(MINUTE)), 2);
    let woke = Moment {
        wall: START + HOUR * SLEPT_HOURS,
        awake: BOOT + MINUTE,
    };
    assert_eq!(tracker.breaks(woke), 3);
}

#[test]
fn the_day_without_an_inactive_period_adds_up_across_restarts() {
    let mut tracker = watching(PRESENT);
    tracker.advance(moment(HOUR * ALMOST_A_DAY));
    let mut restarted = Tracker::new(tracker.memory);
    restarted.signal(PRESENT, moment(NEVER_AWAY_AFTER));
    assert_eq!(
        reason_at(&mut restarted, NEVER_AWAY_AFTER + HOUR),
        Some(Distrust::NeverAway)
    );
}
