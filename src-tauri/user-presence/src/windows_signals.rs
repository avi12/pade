//! The Win32 half: a power setting callback for presence, a message-only window
//! for the session's lock notifications, and the unbiased interrupt time.

use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{OnceLock, mpsc};
use std::time::Duration;

use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Power::{
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, POWERBROADCAST_SETTING, PowerSettingRegisterNotification,
};
use windows::Win32::System::RemoteDesktop::{
    NOTIFY_FOR_THIS_SESSION, WTS_CURRENT_SESSION, WTSFreeMemory, WTSINFOEXW,
    WTSQuerySessionInformationW, WTSRegisterSessionNotification, WTSSessionInfoEx,
};
use windows::Win32::System::SystemServices::{
    GUID_GLOBAL_USER_PRESENCE, GUID_SESSION_USER_PRESENCE,
};
use windows::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DEVICE_NOTIFY_CALLBACK, DefWindowProcW, DispatchMessageW, GetMessageW,
    HWND_MESSAGE, MSG, RegisterClassW, WINDOW_EX_STYLE, WINDOW_STYLE, WM_WTSSESSION_CHANGE,
    WNDCLASSW, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
};
use windows::core::{GUID, PWSTR, w};

use crate::{PresenceSignal, SessionLock, UserActivity, WatchError};

/// `WTSINFOEXW.SessionFlags` values, Windows 8 onwards.
const SESSION_FLAG_LOCKED: i32 = 0;
const SESSION_FLAG_UNLOCKED: i32 = 1;
/// The only `WTSINFOEXW` level there is.
const SESSION_INFORMATION_LEVEL: u32 = 1;
/// Interrupt time counts in units of this many nanoseconds.
const NANOSECONDS_PER_TICK: u64 = 100;

type Listener = Box<dyn Fn(PresenceSignal) + Send + Sync>;

/// The one listener: Windows' callbacks carry no closure.
static LISTENER: OnceLock<Listener> = OnceLock::new();

/// Hand a signal to the listener. It runs inside Windows' callbacks and window
/// procedure, where a panic unwinding out would abort the whole process, so a
/// panicking listener is caught and logged instead.
fn tell(signal: PresenceSignal) {
    let Some(listener) = LISTENER.get() else {
        return;
    };
    if catch_unwind(AssertUnwindSafe(|| listener(signal))).is_err() {
        eprintln!("[pade] presence: the listener panicked on {signal:?}");
    }
}

pub(crate) fn watch(listener: Listener) -> Result<(), WatchError> {
    if LISTENER.set(listener).is_err() {
        return Err(WatchError::AlreadyWatching);
    }

    watch_lock()?;
    watch_presence(&GUID_SESSION_USER_PRESENCE, on_session_presence)?;
    // Documented for services only, so the watch stands without it.
    if let Err(error) = watch_presence(&GUID_GLOBAL_USER_PRESENCE, on_machine_presence) {
        eprintln!("[pade] presence: the whole PC's presence is unavailable: {error:?}");
    }

    Ok(())
}

pub(crate) fn awake_time() -> Duration {
    let mut ticks = 0_u64;
    // SAFETY: `ticks` is a valid, writable u64 for the call's duration.
    let was_read = unsafe { QueryUnbiasedInterruptTime(&raw mut ticks) };
    if !was_read.as_bool() {
        return Duration::ZERO;
    }

    Duration::from_nanos(ticks.saturating_mul(NANOSECONDS_PER_TICK))
}

/// The presence a power setting notification carries.
///
/// # Safety
///
/// `setting` is null or the `POWERBROADCAST_SETTING` Windows passed to the
/// callback now running.
unsafe fn activity_of(setting: *const c_void) -> Option<UserActivity> {
    let setting = setting.cast::<POWERBROADCAST_SETTING>();
    if setting.is_null() {
        return None;
    }

    // SAFETY: Windows passes a `POWERBROADCAST_SETTING` that lives for the call.
    let length = unsafe { (*setting).DataLength };
    let is_a_value = usize::try_from(length).is_ok_and(|length| length >= size_of::<u32>());
    if !is_a_value {
        return None;
    }

    // SAFETY: `Data` holds `DataLength` bytes, checked above to cover a u32.
    let value = unsafe { (&raw const (*setting).Data).cast::<u32>().read_unaligned() };
    UserActivity::from_value(value)
}

/// Forward the presence a power setting notification carries, as the signal
/// `signal_of` builds from it.
///
/// # Safety
///
/// `setting` is null or the `POWERBROADCAST_SETTING` Windows passed to the
/// callback now running.
unsafe fn forward_presence(
    setting: *const c_void,
    signal_of: fn(UserActivity) -> PresenceSignal,
) -> u32 {
    // SAFETY: the caller's own guarantee about `setting`.
    if let Some(activity) = unsafe { activity_of(setting) } {
        tell(signal_of(activity));
    }
    ERROR_SUCCESS.0
}

unsafe extern "system" fn on_session_presence(
    _context: *const c_void,
    _kind: u32,
    setting: *const c_void,
) -> u32 {
    // SAFETY: this is the callback's own argument.
    unsafe { forward_presence(setting, PresenceSignal::Activity) }
}

unsafe extern "system" fn on_machine_presence(
    _context: *const c_void,
    _kind: u32,
    setting: *const c_void,
) -> u32 {
    // SAFETY: this is the callback's own argument.
    unsafe { forward_presence(setting, PresenceSignal::MachineActivity) }
}

/// Registered with a callback rather than a window; Windows sends the current
/// value at once. The parameters are leaked, as the watch never ends.
fn watch_presence(
    setting: &GUID,
    callback: unsafe extern "system" fn(*const c_void, u32, *const c_void) -> u32,
) -> Result<(), WatchError> {
    let parameters = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
        Callback: Some(callback),
        Context: std::ptr::null_mut(),
    }));
    let recipient = HANDLE(std::ptr::from_mut(parameters).cast());
    let mut registration = std::ptr::null_mut();
    // SAFETY: with `DEVICE_NOTIFY_CALLBACK` the recipient is a pointer to the
    // subscribe parameters, which live for the process; the other pointers are
    // valid for the call.
    let answer = unsafe {
        PowerSettingRegisterNotification(
            setting,
            DEVICE_NOTIFY_CALLBACK,
            recipient,
            &raw mut registration,
        )
    };
    let is_refused = answer != ERROR_SUCCESS;
    if is_refused {
        return Err(WatchError::PresenceNotification(answer.0));
    }

    Ok(())
}

unsafe extern "system" fn on_window_message(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let is_session_change = message == WM_WTSSESSION_CHANGE;
    if is_session_change {
        match u32::try_from(wparam.0) {
            Ok(WTS_SESSION_LOCK) => tell(PresenceSignal::Lock(SessionLock::Locked)),
            Ok(WTS_SESSION_UNLOCK) => tell(PresenceSignal::Lock(SessionLock::Unlocked)),
            _ => {}
        }
    }

    // SAFETY: the arguments are the ones Windows handed this window procedure.
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

/// A message-only window subscribed to this session's changes.
fn create_session_window() -> windows::core::Result<()> {
    let class_name = w!("PadeUserPresence");
    // SAFETY: asking for the running module's own handle.
    let instance = unsafe { GetModuleHandleW(None) }?;
    let class = WNDCLASSW {
        lpfnWndProc: Some(on_window_message),
        hInstance: instance.into(),
        lpszClassName: class_name,
        ..Default::default()
    };
    // SAFETY: `class` is fully initialised and its strings are static. A zero
    // answer shows up as the window failing to be created.
    unsafe { RegisterClassW(&raw const class) };
    // SAFETY: the class was registered above; a message-only window takes no
    // size, menu or creation data.
    let window = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class_name,
            None,
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(instance.into()),
            None,
        )
    }?;
    // SAFETY: `window` was just created by this thread and is never destroyed.
    unsafe { WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) }
}

fn pump_messages() {
    let mut message = MSG::default();
    loop {
        // SAFETY: `message` is valid and writable for the call.
        let answer = unsafe { GetMessageW(&raw mut message, None, 0, 0) };
        let is_over = answer.0 <= 0;
        if is_over {
            return;
        }

        // SAFETY: `message` was just filled by `GetMessageW`.
        unsafe { DispatchMessageW(&raw const message) };
    }
}

/// The current lock state, `None` when Windows cannot say.
fn current_lock() -> Option<SessionLock> {
    let mut buffer = PWSTR::null();
    let mut length = 0_u32;
    // SAFETY: both out-pointers are valid; Windows allocates the buffer, freed
    // below.
    unsafe {
        WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &raw mut buffer,
            &raw mut length,
        )
    }
    .ok()?;

    let holds_information =
        usize::try_from(length).is_ok_and(|length| length >= size_of::<WTSINFOEXW>());
    let flags = holds_information.then(|| {
        // SAFETY: the buffer holds at least one `WTSINFOEXW`, checked above.
        let information = unsafe { buffer.0.cast::<WTSINFOEXW>().read_unaligned() };
        let is_unknown_level = information.Level != SESSION_INFORMATION_LEVEL;
        if is_unknown_level {
            return None;
        }

        // SAFETY: level 1 is the union's only member and the level says it is set.
        Some(unsafe { information.Data.WTSInfoExLevel1.SessionFlags })
    });
    // SAFETY: `buffer` came from `WTSQuerySessionInformationW` and is not used
    // after this.
    unsafe { WTSFreeMemory(buffer.0.cast()) };

    match flags.flatten()? {
        SESSION_FLAG_LOCKED => Some(SessionLock::Locked),
        SESSION_FLAG_UNLOCKED => Some(SessionLock::Unlocked),
        _ => None,
    }
}

/// The lock notifications need a window and its message loop, on a thread of
/// their own.
fn watch_lock() -> Result<(), WatchError> {
    let (ready, outcome) = mpsc::channel();
    std::thread::Builder::new()
        .name("session-lock".into())
        .spawn(move || {
            let created = create_session_window();
            let is_watching = created.is_ok();
            // The receiver waits for this very answer, so it cannot be gone.
            let is_over = ready.send(is_watching).is_err() || !is_watching;
            if is_over {
                return;
            }

            if let Some(lock) = current_lock() {
                tell(PresenceSignal::Lock(lock));
            }

            pump_messages();
        })
        .map_err(|_| WatchError::SessionNotification)?;

    match outcome.recv() {
        Ok(true) => Ok(()),
        _ => Err(WatchError::SessionNotification),
    }
}

#[cfg(test)]
mod tests {
    use crate::windows_signals::current_lock;

    #[test]
    fn windows_says_whether_this_session_is_locked() {
        assert!(current_lock().is_some());
    }
}
