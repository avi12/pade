//! Windows' own in-use history: the stored bytes of one registry value, the
//! system's XPRESS-Huffman expansion for them, and the local clock they are
//! kept by. Only that value is read, nothing is written, and what the bytes mean
//! is the caller's business.

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

#[cfg(windows)]
mod windows_history;

use std::time::Duration;

/// Why Windows gave nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryError {
    /// The value is missing, closed to this user, not bytes or too large.
    Unreadable,
    /// The Compression API refused the bytes, or they expand to another length.
    Undecompressable,
    /// The APIs exist only on Windows.
    Unsupported,
}

/// The bytes Windows stores its in-use history as.
#[cfg(windows)]
pub fn stored_history() -> Result<Vec<u8>, HistoryError> {
    windows_history::stored_history()
}

/// Expand a raw XPRESS-Huffman stream that holds exactly `length` bytes.
#[cfg(windows)]
pub fn decompress_xpress_huffman(
    compressed: &[u8],
    length: usize,
) -> Result<Vec<u8>, HistoryError> {
    windows_history::decompress_xpress_huffman(compressed, length)
}

/// What the local wall clock showed at a time since the Unix epoch, daylight
/// saving included, itself counted from the start of 1970 on that clock.
#[cfg(windows)]
pub fn local_clock(since_epoch: Duration) -> Option<Duration> {
    windows_history::local_clock(since_epoch)
}

/// Without Windows there is no history.
#[cfg(not(windows))]
pub fn stored_history() -> Result<Vec<u8>, HistoryError> {
    Err(HistoryError::Unsupported)
}

/// Without Windows there is nothing to expand it with.
#[cfg(not(windows))]
pub fn decompress_xpress_huffman(
    _compressed: &[u8],
    _length: usize,
) -> Result<Vec<u8>, HistoryError> {
    Err(HistoryError::Unsupported)
}

/// Without Windows no local time is told.
#[cfg(not(windows))]
pub fn local_clock(_since_epoch: Duration) -> Option<Duration> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use std::time::Duration;

    use crate::{decompress_xpress_huffman, local_clock, HistoryError};

    const NOT_A_STREAM: &[u8] = b"not a compressed stream";
    const EXPANDED_LENGTH: usize = 64;
    const SOME_TIME: Duration = Duration::from_hours(500_000);
    const A_DAY: Duration = Duration::from_hours(24);

    #[test]
    fn bytes_that_are_no_stream_are_refused() {
        let refused = decompress_xpress_huffman(NOT_A_STREAM, EXPANDED_LENGTH);
        assert_eq!(refused, Err(HistoryError::Undecompressable));
    }

    #[test]
    fn the_local_clock_is_within_a_day_of_the_universal_one() {
        let local = local_clock(SOME_TIME).expect("a local time");
        assert!(local.abs_diff(SOME_TIME) < A_DAY);
    }
}
