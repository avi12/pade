//! What Windows says about whether the person is at the computer.
//!
//! Nothing here decides anything: there is no idle threshold.
//! `GUID_SESSION_USER_PRESENCE` and `GUID_GLOBAL_USER_PRESENCE` say what Windows
//! thinks of the user, the session notification says whether the session is
//! locked (which presence does not cover: locking is itself input),
//! [`has_activity_signs`] reads on demand the other signs Windows Update holds a
//! restart for, and [`awake_time`] says how long the PC has been awake, so a
//! caller can leave sleep out of what it adds up.

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

use std::time::Duration;

#[cfg(windows)]
mod activity;
#[cfg(windows)]
mod windows_activity;
#[cfg(windows)]
mod windows_signals;

/// `USER_ACTIVITY_PRESENCE`, as `GUID_SESSION_USER_PRESENCE` reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserActivity {
    /// The user is providing input to the session.
    Present,
    /// The user is not present in the session.
    NotPresent,
    /// The user activity timeout has elapsed with no interaction.
    Inactive,
}

const ACTIVITY_PRESENT: u32 = 0;
const ACTIVITY_NOT_PRESENT: u32 = 1;
const ACTIVITY_INACTIVE: u32 = 2;

impl UserActivity {
    /// The activity a notification's value names; `None` for a value Windows
    /// does not document.
    pub fn from_value(value: u32) -> Option<Self> {
        match value {
            ACTIVITY_PRESENT => Some(Self::Present),
            ACTIVITY_NOT_PRESENT => Some(Self::NotPresent),
            ACTIVITY_INACTIVE => Some(Self::Inactive),
            _ => None,
        }
    }
}

/// Whether the session is locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionLock {
    /// The lock screen is up.
    Locked,
    /// The session is in use.
    Unlocked,
}

/// One thing Windows told us.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresenceSignal {
    /// This session's user presence; the current value arrives on registering.
    Activity(UserActivity),
    /// The whole PC's user presence, the one Windows Update reads.
    MachineActivity(UserActivity),
    /// The session's lock state; the current one is sent on registering.
    Lock(SessionLock),
}

/// Why Windows' signals could not be subscribed to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchError {
    /// This process already watches; the watch lasts as long as the process.
    AlreadyWatching,
    /// The presence notification was refused, with Windows' error code.
    PresenceNotification(u32),
    /// The session lock notification could not be set up.
    SessionNotification,
    /// Windows' signals exist only on Windows.
    Unsupported,
}

/// Send every presence and lock signal to `listener`, from now until the
/// process ends. The current presence and lock state arrive first.
#[cfg(windows)]
pub fn watch(listener: impl Fn(PresenceSignal) + Send + Sync + 'static) -> Result<(), WatchError> {
    windows_signals::watch(Box::new(listener))
}

/// Windows' signals exist only on Windows.
#[cfg(not(windows))]
pub fn watch(_listener: impl Fn(PresenceSignal) + Send + Sync + 'static) -> Result<(), WatchError> {
    Err(WatchError::Unsupported)
}

/// Whether something besides input says the PC is in use right now: the display
/// is required to stay on, a full screen app or presentation is up, or a phone
/// call or game is running. An app's own full screen window is not counted.
#[cfg(windows)]
pub fn has_activity_signs() -> bool {
    windows_activity::has_activity_signs()
}

/// Without Windows there are no signs.
#[cfg(not(windows))]
pub fn has_activity_signs() -> bool {
    false
}

/// Whether the window at `address` (its `HWND`) is the one Windows has in
/// front: the one the user is in, over every app's windows.
#[cfg(windows)]
pub fn is_foreground_window(address: usize) -> bool {
    windows_activity::is_foreground_window(address)
}

/// Without Windows no window is known to be in front.
#[cfg(not(windows))]
pub fn is_foreground_window(_address: usize) -> bool {
    false
}

/// How long the PC has been awake since it started: it stands still during
/// sleep and hibernation, so a difference of two readings never counts them.
#[cfg(windows)]
pub fn awake_time() -> Duration {
    windows_signals::awake_time()
}

/// Without Windows' clock nothing counts, which is the safe answer.
#[cfg(not(windows))]
pub fn awake_time() -> Duration {
    Duration::ZERO
}

#[cfg(test)]
mod tests {
    use crate::UserActivity;

    #[test]
    fn only_the_documented_values_name_an_activity() {
        assert_eq!(UserActivity::from_value(0), Some(UserActivity::Present));
        assert_eq!(UserActivity::from_value(1), Some(UserActivity::NotPresent));
        assert_eq!(UserActivity::from_value(2), Some(UserActivity::Inactive));
        assert_eq!(UserActivity::from_value(3), None);
    }

    #[cfg(windows)]
    #[test]
    fn the_awake_clock_runs() {
        assert!(crate::awake_time() > std::time::Duration::ZERO);
    }
}
