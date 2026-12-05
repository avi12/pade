//! The wall clock and the awake clock read together, and the sleep between two
//! such readings - for presence's own sums and the calendar's schedule.

use std::time::Duration;

use crate::util::since_unix_epoch;

/// The wall clock running this far past the awake clock between two looks is
/// sleep, not the two reads drifting apart.
const SLEEP_SLACK: Duration = Duration::from_secs(5);

/// Both clocks, read together.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Moment {
    /// Wall clock, since the Unix epoch.
    pub(crate) wall: Duration,
    /// Time the PC has been awake; sleep does not count.
    pub(crate) awake: Duration,
}

impl Moment {
    pub(crate) fn now() -> Self {
        Self {
            wall: since_unix_epoch(),
            awake: user_presence::awake_time(),
        }
    }

    /// Whether the PC slept between `last` and this moment.
    pub(crate) fn has_slept_since(self, last: Self) -> bool {
        let slept = self
            .wall
            .saturating_sub(last.wall)
            .saturating_sub(self.awake.saturating_sub(last.awake));
        slept > SLEEP_SLACK
    }
}
