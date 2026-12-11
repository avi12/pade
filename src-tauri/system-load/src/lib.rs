//! Safe Windows reads of the machine's memory and CPU use for PADE's resource
//! headroom.
//!
//! [`memory_used_percent`] is how much of physical memory is in use right now;
//! [`cpu_times`] is the machine's cumulative CPU time, which two readings turn
//! into a busy share with [`CpuTimes::busy_percent_since`].

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

const WHOLE_PERCENT: u64 = 100;
/// A `FILETIME` is two 32-bit halves of one 64-bit tick count.
#[cfg(windows)]
const HIGH_WORD_SHIFT: u32 = 32;

/// The machine's cumulative CPU time, in Windows' 100 ns ticks, summed over all
/// its cores.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CpuTimes {
    idle: u64,
    total: u64,
}

impl CpuTimes {
    /// How much of the time between `earlier` and `self` the CPU was busy, as a
    /// whole percent; `None` when no time passed between the two readings.
    #[must_use]
    pub fn busy_percent_since(self, earlier: Self) -> Option<u8> {
        let total = self
            .total
            .checked_sub(earlier.total)
            .filter(|&span| span > 0)?;
        let idle = self.idle.saturating_sub(earlier.idle).min(total);
        let busy = (total - idle).saturating_mul(WHOLE_PERCENT) / total;
        u8::try_from(busy).ok()
    }
}

#[cfg(windows)]
mod windows_read {
    use crate::{CpuTimes, HIGH_WORD_SHIFT};
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::System::Threading::GetSystemTimes;

    fn ticks(time: FILETIME) -> u64 {
        (u64::from(time.dwHighDateTime) << HIGH_WORD_SHIFT) | u64::from(time.dwLowDateTime)
    }

    pub(super) fn cpu_times() -> windows::core::Result<CpuTimes> {
        let mut idle = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: the three pointers are to live, writable `FILETIME`s that the
        // call fills and does not retain.
        unsafe {
            GetSystemTimes(
                Some(&raw mut idle),
                Some(&raw mut kernel),
                Some(&raw mut user),
            )?;
        }
        // Kernel time already includes the idle time.
        Ok(CpuTimes {
            idle: ticks(idle),
            total: ticks(kernel) + ticks(user),
        })
    }

    pub(super) fn memory_used_percent() -> windows::core::Result<u8> {
        let mut status = MEMORYSTATUSEX {
            dwLength: u32::try_from(size_of::<MEMORYSTATUSEX>())
                .map_err(|_| windows::core::Error::from_hresult(windows::core::HRESULT(-1)))?,
            ..Default::default()
        };
        // SAFETY: `status` is a live `MEMORYSTATUSEX` with its length set, which
        // the call fills and does not retain.
        unsafe { GlobalMemoryStatusEx(&raw mut status)? };
        Ok(u8::try_from(status.dwMemoryLoad).unwrap_or(u8::MAX))
    }
}

/// The machine's cumulative CPU time now.
#[cfg(windows)]
pub fn cpu_times() -> windows::core::Result<CpuTimes> {
    windows_read::cpu_times()
}

/// How much of the machine's physical memory is in use, as a whole percent.
#[cfg(windows)]
pub fn memory_used_percent() -> windows::core::Result<u8> {
    windows_read::memory_used_percent()
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    use crate::memory_used_percent;
    use crate::CpuTimes;

    fn times(idle: u64, total: u64) -> CpuTimes {
        CpuTimes { idle, total }
    }

    #[test]
    fn a_half_idle_span_is_half_busy() {
        assert_eq!(times(50, 100).busy_percent_since(times(0, 0)), Some(50));
    }

    #[test]
    fn only_the_span_between_readings_counts() {
        assert_eq!(
            times(150, 200).busy_percent_since(times(100, 100)),
            Some(50)
        );
    }

    #[test]
    fn no_time_between_readings_is_unknown() {
        assert_eq!(times(10, 100).busy_percent_since(times(10, 100)), None);
    }

    #[test]
    fn an_idle_count_past_the_span_is_never_over_busy() {
        assert_eq!(times(500, 100).busy_percent_since(times(0, 0)), Some(0));
    }

    #[cfg(windows)]
    #[test]
    fn the_machine_reports_a_memory_percentage() {
        assert!(memory_used_percent().is_ok_and(|percent| percent <= 100));
    }
}
