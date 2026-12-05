use std::time::Duration;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, FILETIME, SYSTEMTIME};
use windows::Win32::Storage::Compression::{
    CloseDecompressor, CreateDecompressor, Decompress, COMPRESS_ALGORITHM,
    COMPRESS_ALGORITHM_XPRESS_HUFF, COMPRESS_RAW, DECOMPRESSOR_HANDLE,
};
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_BINARY, RRF_SUBKEY_WOW6464KEY,
};
use windows::Win32::System::Time::{
    FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
};

use crate::HistoryError;

const KEY: PCWSTR = w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Superfetch");
const VALUE: PCWSTR = w!("PfIuHistory");
/// Far past what the history takes; a larger value is something else.
const LARGEST_VALUE: u32 = 64 * 1024;
/// `FILETIME` counts 100 ns ticks from 1601.
const TICKS_PER_SECOND: u64 = 10_000_000;
const SECONDS_FROM_1601_TO_1970: u64 = 11_644_473_600;

pub(crate) fn stored_history() -> Result<Vec<u8>, HistoryError> {
    let mut length = LARGEST_VALUE;
    let capacity = usize::try_from(length).map_err(|_| HistoryError::Unreadable)?;
    let mut bytes = vec![0_u8; capacity];
    // SAFETY: both names are null terminated literals, `bytes` holds the
    // `length` bytes the call may write, and `length` is a valid in and out
    // pointer.
    let outcome = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            KEY,
            VALUE,
            RRF_RT_REG_BINARY | RRF_SUBKEY_WOW6464KEY,
            None,
            Some(bytes.as_mut_ptr().cast()),
            Some(&raw mut length),
        )
    };
    let is_refused = outcome != ERROR_SUCCESS;
    if is_refused {
        return Err(HistoryError::Unreadable);
    }

    bytes.truncate(usize::try_from(length).map_err(|_| HistoryError::Unreadable)?);
    Ok(bytes)
}

/// A decompressor, closed when dropped.
struct Decompressor(DECOMPRESSOR_HANDLE);

impl Decompressor {
    fn xpress_huffman_raw() -> Result<Self, HistoryError> {
        let algorithm = COMPRESS_ALGORITHM(COMPRESS_ALGORITHM_XPRESS_HUFF.0 | COMPRESS_RAW);
        let mut handle = DECOMPRESSOR_HANDLE::default();
        // SAFETY: no allocation routines are given and `handle` is a valid out
        // pointer.
        unsafe { CreateDecompressor(algorithm, None, &raw mut handle) }
            .map_err(|_| HistoryError::Undecompressable)?;
        Ok(Self(handle))
    }
}

impl Drop for Decompressor {
    fn drop(&mut self) {
        // SAFETY: the handle came from `CreateDecompressor` and is closed once.
        if let Err(error) = unsafe { CloseDecompressor(self.0) } {
            eprintln!("[pade] activity history: could not close the decompressor: {error}");
        }
    }
}

pub(crate) fn decompress_xpress_huffman(
    compressed: &[u8],
    length: usize,
) -> Result<Vec<u8>, HistoryError> {
    let decompressor = Decompressor::xpress_huffman_raw()?;
    let mut expanded = vec![0_u8; length];
    let mut written = 0_usize;
    // SAFETY: both buffers are valid for the lengths passed with them, and
    // `written` is a valid out pointer.
    unsafe {
        Decompress(
            decompressor.0,
            Some(compressed.as_ptr().cast()),
            compressed.len(),
            Some(expanded.as_mut_ptr().cast()),
            expanded.len(),
            Some(&raw mut written),
        )
    }
    .map_err(|_| HistoryError::Undecompressable)?;
    let is_other_length = written != length;
    if is_other_length {
        return Err(HistoryError::Undecompressable);
    }

    Ok(expanded)
}

pub(crate) fn local_clock(since_epoch: Duration) -> Option<Duration> {
    let ticks = since_epoch
        .as_secs()
        .checked_add(SECONDS_FROM_1601_TO_1970)?
        .checked_mul(TICKS_PER_SECOND)?;
    let universal = FILETIME {
        dwLowDateTime: u32::try_from(ticks & u64::from(u32::MAX)).ok()?,
        dwHighDateTime: u32::try_from(ticks >> u32::BITS).ok()?,
    };
    let mut universal_fields = SYSTEMTIME::default();
    let mut local_fields = SYSTEMTIME::default();
    let mut local = FILETIME::default();
    // SAFETY: every pointer is to a live local of the type the call takes.
    unsafe { FileTimeToSystemTime(&raw const universal, &raw mut universal_fields) }.ok()?;
    // SAFETY: as above; no time zone given means the current one.
    unsafe {
        SystemTimeToTzSpecificLocalTime(None, &raw const universal_fields, &raw mut local_fields)
    }
    .ok()?;
    // SAFETY: as above.
    unsafe { SystemTimeToFileTime(&raw const local_fields, &raw mut local) }.ok()?;
    let local_ticks =
        (u64::from(local.dwHighDateTime) << u32::BITS) | u64::from(local.dwLowDateTime);
    (local_ticks / TICKS_PER_SECOND)
        .checked_sub(SECONDS_FROM_1601_TO_1970)
        .map(Duration::from_secs)
}
