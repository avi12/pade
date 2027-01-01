//! "The newest call wins" for work that leaves the calling thread: two blocking
//! jobs can start in either order, so each call takes a number before it goes
//! and only the newest number's job may apply what it asked for.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Numbers the requests for one thing, in the order they arrived.
#[derive(Default)]
pub(crate) struct Requests(AtomicU64);

impl Requests {
    /// No request begun yet; `const` so a `static` can hold one.
    pub(crate) const fn new() -> Self {
        Self(AtomicU64::new(0))
    }

    /// Take a ticket for a new request, superseding every earlier one.
    pub(crate) fn begin(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Whether no newer request has begun since `ticket` was taken.
    pub(crate) fn is_latest(&self, ticket: u64) -> bool {
        self.0.load(Ordering::SeqCst) == ticket
    }
}

/// One resource that each request replaces: `held` serialises the work on it
/// (and nothing else, so it may be held across I/O), while `requests` lets a
/// job that lost the race for it to a newer one step aside.
#[derive(Default)]
pub(crate) struct LatestSlot<Held> {
    pub(crate) requests: Requests,
    pub(crate) held: Mutex<Held>,
}
