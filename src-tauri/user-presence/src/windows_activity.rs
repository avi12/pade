//! The Win32 and ntdll reads behind [`crate::has_activity_signs`]. Reading only:
//! nothing here asks Windows to keep anything on.

use std::ffi::c_void;
use std::sync::Once;

use windows::Win32::System::Power::{CallNtPowerInformation, SystemExecutionState};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Shell::SHQueryUserNotificationState;
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

use crate::activity::{
    FLAG_SIZE, GAME_ACTIVE_STATE, PHONE_CALL_STATE, StateAnswer, flag, is_display_required,
    is_screen_taken,
};

#[link(name = "ntdll")]
unsafe extern "system" {
    /// Undocumented; the signature is the one Windows' own callers use.
    fn NtQueryWnfStateData(
        state_name: *const u64,
        type_id: *const c_void,
        explicit_scope: *const c_void,
        change_stamp: *mut u32,
        buffer: *mut c_void,
        buffer_size: *mut u32,
    ) -> i32;
}

/// One undocumented flag, with its single log line for when it cannot be read.
struct StateFlag {
    name: u64,
    label: &'static str,
    failure_log: Once,
}

static PHONE_CALL: StateFlag = StateFlag {
    name: PHONE_CALL_STATE,
    label: "phone call",
    failure_log: Once::new(),
};
static GAME_ACTIVE: StateFlag = StateFlag {
    name: GAME_ACTIVE_STATE,
    label: "game",
    failure_log: Once::new(),
};

impl StateFlag {
    fn query(&self) -> StateAnswer {
        let mut change_stamp = 0_u32;
        let mut value = 0_u32;
        let mut size = FLAG_SIZE;
        // SAFETY: the name, stamp, buffer and size are valid for the call, and
        // `size` states the buffer's real length.
        let status = unsafe {
            NtQueryWnfStateData(
                &raw const self.name,
                std::ptr::null(),
                std::ptr::null(),
                &raw mut change_stamp,
                (&raw mut value).cast(),
                &raw mut size,
            )
        };
        StateAnswer {
            status,
            change_stamp,
            size,
            value,
        }
    }

    fn is_up(&self) -> bool {
        let answer = self.query();
        flag(answer).unwrap_or_else(|| {
            self.failure_log.call_once(|| {
                eprintln!(
                    "[pade] presence: Windows' {} state can't be read: {answer:?}",
                    self.label
                );
            });
            false
        })
    }
}

fn holds_the_display() -> bool {
    let mut state = 0_u32;
    // SAFETY: `SystemExecutionState` takes no input and writes one u32, whose
    // length is stated.
    let status = unsafe {
        CallNtPowerInformation(
            SystemExecutionState,
            None,
            0,
            Some((&raw mut state).cast()),
            u32::try_from(size_of::<u32>()).unwrap_or_default(),
        )
    };
    status.is_ok() && is_display_required(state)
}

pub(crate) fn is_foreground_window(address: usize) -> bool {
    // SAFETY: asking which window is in front; nothing is dereferenced.
    let window = unsafe { GetForegroundWindow() };
    window.0.addr() == address
}

fn is_own_window_in_front() -> bool {
    let mut owner = 0_u32;
    // SAFETY: asking which window is in front; a null one has no owner.
    let window = unsafe { GetForegroundWindow() };
    // SAFETY: `owner` is valid and writable for the call.
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut owner)) };
    // SAFETY: asking for this process' own id.
    owner == unsafe { GetCurrentProcessId() }
}

fn is_the_screen_taken() -> bool {
    // SAFETY: the call only reads the shell's state.
    unsafe { SHQueryUserNotificationState() }
        .is_ok_and(|state| is_screen_taken(state.0, is_own_window_in_front()))
}

pub(crate) fn has_activity_signs() -> bool {
    holds_the_display() || is_the_screen_taken() || PHONE_CALL.is_up() || GAME_ACTIVE.is_up()
}

#[cfg(test)]
mod tests {
    use crate::activity::flag;
    use crate::windows_activity::{GAME_ACTIVE, PHONE_CALL};

    #[test]
    fn windows_answers_for_both_states_in_the_understood_shape() {
        assert!(flag(PHONE_CALL.query()).is_some());
        assert!(flag(GAME_ACTIVE.query()).is_some());
    }
}
