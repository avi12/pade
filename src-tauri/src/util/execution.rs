//! Running work and processes: worker threads off the UI thread, bounded
//! concurrency, latest-only request slots, child processes, executable lookup
//! and (on Windows) registry reads.

pub(crate) mod blocking;
pub(crate) mod concurrent;
pub(crate) mod executables;
pub(crate) mod latest;
pub(crate) mod process;
#[cfg(windows)]
pub(crate) mod registry;
