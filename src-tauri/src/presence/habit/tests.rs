use crate::presence::habit::*;

const TOLERANCE: f64 = 1e-9;
const FOUR_WEEKS: f64 = 4.0;
const THREE_WEEKS: f64 = 3.0;
/// One week away of the four the two sources saw between them, over three.
const POOLED_AWAY: f64 = 0.75;

struct Fixed(AbsenceSource, Evidence);

impl Habit for Fixed {
    fn source(&self) -> AbsenceSource {
        self.0
    }

    fn evidence(&self, _time: Duration) -> Evidence {
        self.1
    }
}

fn seen(observed: f64, away: f64) -> Evidence {
    Evidence { observed, away }
}

#[test]
fn agreeing_sources_are_believed_no_more_than_the_better_informed_one() {
    let learned = Fixed(AbsenceSource::Habit, seen(2.0, 2.0));
    let windows = Fixed(AbsenceSource::WindowsHistory, seen(FOUR_WEEKS, FOUR_WEEKS));
    let (evidence, source) = combined(&[&learned, &windows], Duration::ZERO);
    assert_eq!(evidence, seen(FOUR_WEEKS, FOUR_WEEKS));
    assert_eq!(source, AbsenceSource::WindowsHistory);
}

#[test]
fn disagreeing_sources_are_weighed_by_what_each_saw() {
    let learned = Fixed(AbsenceSource::Habit, seen(1.0, 1.0));
    let windows = Fixed(AbsenceSource::WindowsHistory, seen(THREE_WEEKS, 0.0));
    let (evidence, _) = combined(&[&learned, &windows], Duration::ZERO);
    assert!((evidence.observed - THREE_WEEKS).abs() < TOLERANCE);
    assert!((evidence.away - POOLED_AWAY).abs() < TOLERANCE);
}

#[test]
fn a_source_that_saw_nothing_changes_nothing() {
    let learned = Fixed(AbsenceSource::Habit, seen(2.0, 1.0));
    let windows = Fixed(AbsenceSource::WindowsHistory, Evidence::default());
    let (evidence, source) = combined(&[&learned, &windows], Duration::ZERO);
    assert_eq!(evidence, seen(2.0, 1.0));
    assert_eq!(source, AbsenceSource::Habit);
    assert_eq!(combined(&[], Duration::ZERO).0, Evidence::default());
}
