//! The bytes of the stored history, checked all the way down. A container
//! (magic, expanded length, CRC32 of the whole with that field zeroed, then
//! XPRESS-Huffman data) holds: the version, the times of the first record and of
//! the last update, four weeks of quarter hours - newest day first, each from
//! local midnight - and a tail nobody has decoded.

use activity_history::HistoryError;

use crate::presence::habit::Evidence;
use crate::presence::windows_history::{LocalDay, Rejection, DAYS_PER_WEEK, QUARTERS_PER_DAY};
use crate::util::days_since_epoch;

const MAGIC: [u8; 4] = *b"MAM\x84";
const VERSION: u32 = 6;
const RECORDED_DAYS: usize = 4 * 7;
const UNDECODED_TAIL: usize = 192;
const SYSTEM_TIME_BYTES: usize = 16;
const DAY_BYTES: usize = QUARTERS_PER_DAY * size_of::<u16>();
/// Version, two times, the days and the tail.
const EXPANDED_LENGTH: usize =
    size_of::<u32>() + 2 * SYSTEM_TIME_BYTES + RECORDED_DAYS * DAY_BYTES + UNDECODED_TAIL;
/// A history not updated this long no longer tells how the user lives.
const OLDEST_UPDATE_DAYS: u64 = 14;
const EARLIEST_YEAR: u16 = 2000;
const LATEST_YEAR: u16 = 2200;
const DECEMBER: u16 = 12;
const HOURS_PER_DAY: u16 = 24;
const SIXTY: u16 = 60;
const MILLISECONDS_PER_SECOND: u16 = 1000;
/// A quarter hour that was not recorded.
const EXCLUDED: u16 = 0x1;
/// A quarter hour the PC was in use in.
const IN_USE: u16 = 0x2;
/// CRC-32 (IEEE), reflected.
const CRC_POLYNOMIAL: u32 = 0xEDB8_8320;

fn crc32<'bytes>(parts: impl IntoIterator<Item = &'bytes [u8]>) -> u32 {
    let mut checksum = u32::MAX;
    for &byte in parts.into_iter().flatten() {
        checksum ^= u32::from(byte);
        for _ in 0..u8::BITS {
            let mask = (checksum & 1).wrapping_neg();
            checksum = (checksum >> 1) ^ (CRC_POLYNOMIAL & mask);
        }
    }
    !checksum
}

/// Check the container and expand what it holds.
pub(super) fn open(
    stored: &[u8],
    expand: impl FnOnce(&[u8], usize) -> Result<Vec<u8>, HistoryError>,
) -> Result<Vec<u8>, Rejection> {
    let (magic, rest) = stored.split_first_chunk().ok_or(Rejection::Container)?;
    let (length, rest) = rest.split_first_chunk().ok_or(Rejection::Container)?;
    let (checksum, compressed) = rest.split_first_chunk().ok_or(Rejection::Container)?;
    let is_expected_length =
        usize::try_from(u32::from_le_bytes(*length)).ok() == Some(EXPANDED_LENGTH);
    let is_known = *magic == MAGIC && is_expected_length && !compressed.is_empty();
    if !is_known {
        return Err(Rejection::Container);
    }

    let blank = [0_u8; 4];
    let actual = crc32([magic.as_slice(), length, &blank, compressed]);
    let is_damaged = actual != u32::from_le_bytes(*checksum);
    if is_damaged {
        return Err(Rejection::Checksum);
    }

    let expanded = expand(compressed, EXPANDED_LENGTH).map_err(Rejection::Unavailable)?;
    let is_other_length = expanded.len() != EXPANDED_LENGTH;
    if is_other_length {
        return Err(Rejection::Layout);
    }

    Ok(expanded)
}

fn words(bytes: &[u8]) -> impl Iterator<Item = u16> + '_ {
    let (pairs, _) = bytes.as_chunks();
    pairs.iter().map(|&pair| u16::from_le_bytes(pair))
}

/// The date of a stored `SYSTEMTIME`, every field checked.
fn day_of(bytes: &[u8; SYSTEM_TIME_BYTES]) -> Option<LocalDay> {
    let mut fields = words(bytes);
    let [year, month, weekday, day, hour, minute, second, millisecond] =
        std::array::from_fn(|_| fields.next().unwrap_or(u16::MAX));
    let is_in_range = (EARLIEST_YEAR..=LATEST_YEAR).contains(&year)
        && (1..=DECEMBER).contains(&month)
        && day >= 1
        && hour < HOURS_PER_DAY
        && minute < SIXTY
        && second < SIXTY
        && millisecond < MILLISECONDS_PER_SECOND;
    if !is_in_range {
        return None;
    }

    let is_december = month == DECEMBER;
    let (next_year, next_month) = if is_december {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let date = days_since_epoch(i64::from(year), i64::from(month), i64::from(day));
    let next_month_start = days_since_epoch(i64::from(next_year), i64::from(next_month), 1);
    let local_day = LocalDay(u64::try_from(date).ok()?);
    let is_consistent = date < next_month_start && local_day.weekday() == u64::from(weekday);
    is_consistent.then_some(local_day)
}

/// The expanded history folded into one week, as of `today`.
pub(super) fn week(expanded: &[u8], today: LocalDay) -> Result<Vec<Evidence>, Rejection> {
    let (version, rest) = expanded.split_first_chunk().ok_or(Rejection::Layout)?;
    let (first, rest) = rest.split_first_chunk().ok_or(Rejection::Layout)?;
    let (updated, rest) = rest.split_first_chunk().ok_or(Rejection::Layout)?;
    let days = rest
        .get(..RECORDED_DAYS * DAY_BYTES)
        .ok_or(Rejection::Layout)?;
    let (Some(first), Some(updated)) = (day_of(first), day_of(updated)) else {
        return Err(Rejection::Layout);
    };
    let is_known = u32::from_le_bytes(*version) == VERSION && first <= updated;
    if !is_known {
        return Err(Rejection::Layout);
    }
    // A day ahead is a clock or time zone change, not an old history.
    let is_current =
        updated.0 <= today.0 + 1 && today.0.saturating_sub(updated.0) <= OLDEST_UPDATE_DAYS;
    if !is_current {
        return Err(Rejection::Stale);
    }

    let mut week = vec![Evidence::default(); usize::from(DAYS_PER_WEEK) * QUARTERS_PER_DAY];
    let mut was_ever_in_use = false;
    let (days, _) = days.as_chunks::<DAY_BYTES>();
    for (days_back, day) in (0..).zip(days) {
        let date = LocalDay(updated.0.saturating_sub(days_back));
        let is_before_the_records = date < first;
        if is_before_the_records {
            break;
        }

        let quarters = date
            .first_quarter()
            .and_then(|start| week.get_mut(start..start + QUARTERS_PER_DAY))
            .ok_or(Rejection::Layout)?;
        for (quarter, flags) in quarters.iter_mut().zip(words(day)) {
            let is_recorded = flags & EXCLUDED == 0;
            if !is_recorded {
                continue;
            }

            quarter.observed += 1.0;
            let is_in_use = flags & IN_USE != 0;
            if is_in_use {
                was_ever_in_use = true;
            } else {
                quarter.away += 1.0;
            }
        }
    }
    if !was_ever_in_use {
        return Err(Rejection::NeverInUse);
    }

    Ok(week)
}
