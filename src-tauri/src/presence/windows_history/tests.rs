//! Made-up histories only: no recorded data of anyone belongs here.

use std::time::Duration;

use activity_history::HistoryError;

use crate::presence::habit::{Evidence, Habit};
use crate::presence::windows_history::container::{open, week};
use crate::presence::windows_history::*;

const LENGTH: usize = 5604;
const FIRST_AT: usize = 4;
const UPDATED_AT: usize = 20;
const UPDATED_WEEKDAY_AT: usize = 24;
const VERSION: [u16; 2] = [6, 0];
const OTHER_VERSION: [u16; 2] = [7, 0];
const A_WEEK_BACK: usize = 7;
const TWO_WEEKS_BACK: usize = 14;
/// Sunday 2026-11-29, six days before the update.
const LATE_FIRST: [u16; 8] = [2026, 11, 0, 29, 0, 0, 0, 0];
/// 30 February.
const NO_SUCH_DATE: [u16; 8] = [2026, 2, 1, 30, 0, 0, 0, 0];
const TUESDAY: u16 = 2;
const CUT_SHORT: usize = 46;
const RECORDED_WEEKS: f64 = 3.0;
const LONG_AFTER: LocalDay = LocalDay(TODAY.0 + 15);
const NOW: Duration = Duration::from_hours(1000);
const LATER: Duration = Duration::from_hours(1100);
const DAYS_AT: usize = 36;
const IN_USE: u16 = 0x12;
const IDLE: u16 = 0x10;
const EXCLUDED: u16 = 0x1;
/// Saturday 2026-12-05.
const UPDATED: [u16; 8] = [2026, 12, 6, 5, 12, 0, 0, 0];
/// Tuesday 2026-01-06.
const FIRST: [u16; 8] = [2026, 1, 2, 6, 9, 0, 0, 0];
const TODAY: LocalDay = LocalDay(20_792);
const SATURDAY: usize = 6 * QUARTERS_PER_DAY;
/// The CRC-32 of the made-up container below, from another implementation.
const STORED_CHECKSUM: u32 = 0x369a_eb29;

fn put(bytes: &mut [u8], offset: usize, values: &[u16]) {
    let places = bytes.iter_mut().skip(offset);
    let new = values.iter().flat_map(|value| value.to_le_bytes());
    for (place, byte) in places.zip(new) {
        *place = byte;
    }
}

/// Four recorded weeks, every quarter hour `flags`.
fn history(flags: u16, first: [u16; 8]) -> Vec<u8> {
    let mut bytes = vec![0; LENGTH];
    put(&mut bytes, 0, &VERSION);
    put(&mut bytes, FIRST_AT, &first);
    put(&mut bytes, UPDATED_AT, &UPDATED);
    put(&mut bytes, DAYS_AT, &vec![flags; 28 * QUARTERS_PER_DAY]);
    bytes
}

/// The first quarter of the day `days_back` before the last update.
fn mark(bytes: &mut [u8], days_back: usize, flags: u16) {
    put(bytes, DAYS_AT + days_back * QUARTERS_PER_DAY * 2, &[flags]);
}

#[test]
fn a_week_counts_the_idle_weeks_among_the_recorded_ones() {
    let mut bytes = history(IN_USE, FIRST);
    mark(&mut bytes, 0, IDLE);
    mark(&mut bytes, A_WEEK_BACK, IDLE);
    mark(&mut bytes, TWO_WEEKS_BACK, EXCLUDED);
    let week = week(&bytes, TODAY).expect("a week");
    let saturday = week.get(SATURDAY).copied().expect("a quarter");
    let expected = Evidence {
        observed: RECORDED_WEEKS,
        away: 2.0,
    };
    assert_eq!(saturday, expected);
}

#[test]
fn days_before_the_first_record_are_not_weeks_of_data() {
    let bytes = history(IN_USE, LATE_FIRST);
    let week = week(&bytes, TODAY).expect("a week");
    let quarters: f64 = week.iter().map(|quarter| quarter.observed).sum();
    assert!((quarters - 7.0 * 96.0).abs() < f64::EPSILON);
}

#[test]
fn anything_unexpected_is_rejected() {
    let good = history(IN_USE, FIRST);
    assert!(week(&good, TODAY).is_ok());
    let mut other_version = good.clone();
    put(&mut other_version, 0, &OTHER_VERSION);
    assert_eq!(week(&other_version, TODAY), Err(Rejection::Layout));
    let mut wrong_weekday = good.clone();
    put(&mut wrong_weekday, UPDATED_WEEKDAY_AT, &[TUESDAY]);
    assert_eq!(week(&wrong_weekday, TODAY), Err(Rejection::Layout));
    let no_such_date = history(IN_USE, NO_SUCH_DATE);
    assert_eq!(week(&no_such_date, TODAY), Err(Rejection::Layout));
    let short = good.get(..CUT_SHORT).expect("a part");
    assert_eq!(week(short, TODAY), Err(Rejection::Layout));
    assert_eq!(week(&good, LONG_AFTER), Err(Rejection::Stale));
    let never_used = history(IDLE, FIRST);
    assert_eq!(week(&never_used, TODAY), Err(Rejection::NeverInUse));
}

fn container(magic: [u8; 4], length: u32, checksum: u32) -> Vec<u8> {
    let mut stored = magic.to_vec();
    stored.extend(length.to_le_bytes());
    stored.extend(checksum.to_le_bytes());
    stored.extend(b"data");
    stored
}

fn expand(_compressed: &[u8], length: usize) -> Result<Vec<u8>, HistoryError> {
    Ok(vec![0; length])
}

#[test]
fn the_container_is_checked_before_it_is_expanded() {
    let length = u32::try_from(LENGTH).expect("a length");
    let good = container(*b"MAM\x84", length, STORED_CHECKSUM);
    assert_eq!(open(&good, expand).map(|bytes| bytes.len()), Ok(LENGTH));
    let damaged = container(*b"MAM\x84", length, STORED_CHECKSUM ^ 1);
    assert_eq!(open(&damaged, expand), Err(Rejection::Checksum));
    for bad in [
        container(*b"MAM\x04", length, STORED_CHECKSUM),
        container(*b"MAM\x84", length + 1, STORED_CHECKSUM),
        b"MAM".to_vec(),
    ] {
        assert_eq!(open(&bad, expand), Err(Rejection::Container));
    }
}

fn universal(time: Duration) -> Option<Duration> {
    Some(time)
}

/// An hour ahead of universal time.
fn ahead(time: Duration) -> Option<Duration> {
    Some(time + Duration::from_hours(1))
}

/// In use all week but the first quarter hour of the last Saturday.
fn idle_at_midnight(local_clock: LocalClock) -> WindowsHabit {
    let mut bytes = history(IN_USE, FIRST);
    mark(&mut bytes, 0, IDLE);
    WindowsHabit {
        week: week(&bytes, TODAY).expect("a week"),
        local_clock,
    }
}

#[test]
fn a_time_is_looked_up_on_the_local_clock() {
    let midnight = Duration::from_secs(TODAY.0 * SECONDS_PER_DAY);
    let hour_before = midnight.saturating_sub(Duration::from_hours(1));
    assert!(idle_at_midnight(universal).evidence(midnight).away > 0.0);
    assert!(idle_at_midnight(ahead).evidence(hour_before).away > 0.0);
    assert!(idle_at_midnight(ahead).evidence(midnight).away <= 0.0);
}

#[test]
fn it_is_read_only_for_a_forecast_and_not_again_for_an_hour() {
    let mut cache = HistoryCache::default();
    let found = |_| Ok(idle_at_midnight(universal));
    assert!(cache.read_with(NOW, NOW, found).is_none());
    let missing = |_| Err(Rejection::Container);
    assert!(cache.read_with(LATER, NOW, missing).is_none());
    assert!(cache.read_with(LATER, NOW, found).is_none());
    assert!(cache.read_with(LATER, NOW + REREAD_AFTER, found).is_some());
}
