//! The stretches the connected calendar says are busy: times only, kept in
//! memory. Empty while no calendar is connected, which changes nothing.

use std::time::Duration;

use serde::{Serialize, Serializer};

use crate::util::whole_milliseconds;

fn as_milliseconds<S: Serializer>(time: &Duration, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_u64(whole_milliseconds(*time))
}

/// One busy stretch, since the Unix epoch; the end is not part of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) struct BusyInterval {
    #[serde(serialize_with = "as_milliseconds")]
    pub(crate) start: Duration,
    #[serde(serialize_with = "as_milliseconds")]
    pub(crate) end: Duration,
}

/// Busy stretches in order, none overlapping or touching.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct BusyTimes(Vec<BusyInterval>);

impl BusyTimes {
    pub(crate) fn new(mut intervals: Vec<BusyInterval>) -> Self {
        intervals.retain(|interval| interval.start < interval.end);
        intervals.sort_by_key(|interval| interval.start);
        let mut merged: Vec<BusyInterval> = Vec::with_capacity(intervals.len());
        for interval in intervals {
            match merged.last_mut() {
                Some(last) if interval.start <= last.end => last.end = last.end.max(interval.end),
                _ => merged.push(interval),
            }
        }
        Self(merged)
    }

    pub(crate) fn contains(&self, time: Duration) -> bool {
        self.under_way(time).is_some()
    }

    /// The stretch under way at `time`.
    pub(crate) fn under_way(&self, time: Duration) -> Option<BusyInterval> {
        self.upcoming(time)
            .filter(|interval| interval.start <= time)
    }

    /// The stretch under way at `time`, else the next one.
    pub(crate) fn upcoming(&self, time: Duration) -> Option<BusyInterval> {
        self.0.iter().copied().find(|interval| interval.end > time)
    }

    /// The stretches at least `shortest` long, and the rest.
    pub(crate) fn split_by_length(&self, shortest: Duration) -> (Self, Self) {
        let (long, short) = self
            .0
            .iter()
            .copied()
            .partition(|interval| interval.end.saturating_sub(interval.start) >= shortest);
        (Self(long), Self(short))
    }

    /// Whole stretches that reach into the time from `from` to `until`.
    pub(crate) fn between(&self, from: Duration, until: Duration) -> Vec<BusyInterval> {
        self.0
            .iter()
            .copied()
            .filter(|interval| interval.end > from && interval.start < until)
            .collect()
    }

    /// The first start or end of a stretch after `time`.
    pub(crate) fn boundary_after(&self, time: Duration) -> Option<Duration> {
        self.0
            .iter()
            .flat_map(|interval| [interval.start, interval.end])
            .find(|&boundary| boundary > time)
    }

    /// How much of the `span` from `from` is busy.
    pub(crate) fn within(&self, from: Duration, span: Duration) -> Duration {
        let until = from.saturating_add(span);
        self.0
            .iter()
            .map(|interval| {
                interval
                    .end
                    .min(until)
                    .saturating_sub(interval.start.max(from))
            })
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use crate::presence::busy::*;

    fn seconds(start: u64, end: u64) -> BusyInterval {
        BusyInterval {
            start: Duration::from_secs(start),
            end: Duration::from_secs(end),
        }
    }

    #[test]
    fn overlapping_and_touching_stretches_are_one() {
        let busy = BusyTimes::new(vec![
            seconds(30, 40),
            seconds(10, 20),
            seconds(20, 25),
            seconds(50, 50),
        ]);
        assert_eq!(busy, BusyTimes(vec![seconds(10, 25), seconds(30, 40)]));
    }

    #[test]
    fn a_stretch_holds_its_start_and_not_its_end() {
        let busy = BusyTimes::new(vec![seconds(10, 20)]);
        assert!(busy.contains(Duration::from_secs(10)));
        assert!(!busy.contains(Duration::from_secs(20)));
        assert!(!busy.contains(Duration::from_secs(9)));
        assert_eq!(busy.upcoming(Duration::from_secs(5)), Some(seconds(10, 20)));
        assert_eq!(busy.upcoming(Duration::from_secs(20)), None);
    }

    #[test]
    fn the_next_boundary_is_a_start_or_an_end() {
        let busy = BusyTimes::new(vec![seconds(10, 20)]);
        let after = |time| busy.boundary_after(Duration::from_secs(time));
        assert_eq!(after(5), Some(Duration::from_secs(10)));
        assert_eq!(after(10), Some(Duration::from_secs(20)));
        assert_eq!(after(20), None);
    }

    #[test]
    fn the_busy_part_of_a_span_counts_every_overlap() {
        const HALFWAY_INTO_THE_FIRST: Duration = Duration::from_secs(15);
        const SPAN: Duration = Duration::from_secs(20);
        let busy = BusyTimes::new(vec![seconds(10, 20), seconds(30, 40)]);
        let part = busy.within(HALFWAY_INTO_THE_FIRST, SPAN);
        assert_eq!(part, Duration::from_secs(10));
    }
}
