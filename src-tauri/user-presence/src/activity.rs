//! The signs, besides input, that Windows Update's own "is someone using this
//! PC" check defers a restart on, read in its order. The values are interpreted
//! as that check does; its power, battery and servicing checks are about whether
//! a restart is safe rather than about a person, so they are not read.

/// `ES_DISPLAY_REQUIRED` in the system execution state.
const DISPLAY_REQUIRED: u32 = 0x2;

/// `QUERY_USER_NOTIFICATION_STATE` values Update counts as full screen or
/// presenting.
const NOTIFICATIONS_BUSY: i32 = 2;
const NOTIFICATIONS_D3D_FULL_SCREEN: i32 = 3;
const NOTIFICATIONS_PRESENTATION_MODE: i32 = 4;
const NOTIFICATIONS_QUIET_TIME: i32 = 6;
const NOTIFICATIONS_APP: i32 = 7;

/// Undocumented WNF state names.
pub(crate) const PHONE_CALL_STATE: u64 = 0x4188_063D_A3BC_2875;
pub(crate) const GAME_ACTIVE_STATE: u64 = 0x41C6_033F_A3BC_1075;
/// Both hold one 32-bit flag.
pub(crate) const FLAG_SIZE: u32 = 4;
const STATUS_BUFFER_TOO_SMALL: i32 = i32::from_ne_bytes(0xC000_0023_u32.to_ne_bytes());

pub(crate) fn is_display_required(execution_state: u32) -> bool {
    execution_state & DISPLAY_REQUIRED != 0
}

/// A full screen window of the caller's own says nothing about the person.
pub(crate) fn is_screen_taken(notification_state: i32, is_own_window_in_front: bool) -> bool {
    match notification_state {
        NOTIFICATIONS_BUSY | NOTIFICATIONS_D3D_FULL_SCREEN | NOTIFICATIONS_APP => {
            !is_own_window_in_front
        }
        NOTIFICATIONS_PRESENTATION_MODE | NOTIFICATIONS_QUIET_TIME => true,
        _ => false,
    }
}

/// What one query of a WNF state answered.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StateAnswer {
    pub(crate) status: i32,
    /// Zero while nothing was ever published.
    pub(crate) change_stamp: u32,
    pub(crate) size: u32,
    pub(crate) value: u32,
}

/// Whether the flag is up; `None` when the answer is not one understood.
pub(crate) fn flag(answer: StateAnswer) -> Option<bool> {
    let is_failure = answer.status < 0 && answer.status != STATUS_BUFFER_TOO_SMALL;
    if is_failure {
        return None;
    }

    let is_unpublished = answer.change_stamp == 0;
    if is_unpublished {
        return Some(false);
    }

    (answer.size == FLAG_SIZE).then_some(answer.value != 0)
}

#[cfg(test)]
mod tests {
    use crate::activity::*;

    const SYSTEM_REQUIRED_ONLY: u32 = 0x1;
    const ACCESS_DENIED: i32 = -1;
    const PUBLISHED: StateAnswer = StateAnswer {
        status: 0,
        change_stamp: 1,
        size: FLAG_SIZE,
        value: 1,
    };

    #[test]
    fn only_the_display_bit_counts() {
        assert!(is_display_required(DISPLAY_REQUIRED));
        assert!(!is_display_required(SYSTEM_REQUIRED_ONLY));
    }

    #[test]
    fn full_screen_and_presenting_count_and_the_rest_do_not() {
        let counted: Vec<i32> = (1..=NOTIFICATIONS_APP)
            .filter(|&state| is_screen_taken(state, false))
            .collect();
        assert_eq!(counted, vec![2, 3, 4, 6, 7]);
    }

    #[test]
    fn an_own_window_in_front_is_no_full_screen_sign() {
        assert!(!is_screen_taken(NOTIFICATIONS_BUSY, true));
        assert!(is_screen_taken(NOTIFICATIONS_PRESENTATION_MODE, true));
    }

    #[test]
    fn a_flag_is_read_only_from_an_understood_answer() {
        assert_eq!(flag(PUBLISHED), Some(true));
        let down = StateAnswer {
            value: 0,
            ..PUBLISHED
        };
        assert_eq!(flag(down), Some(false));
        let never_published = StateAnswer {
            change_stamp: 0,
            size: 0,
            ..PUBLISHED
        };
        assert_eq!(flag(never_published), Some(false));
        let larger = StateAnswer {
            status: STATUS_BUFFER_TOO_SMALL,
            size: FLAG_SIZE * 2,
            ..PUBLISHED
        };
        assert_eq!(flag(larger), None);
        let refused = StateAnswer {
            status: ACCESS_DENIED,
            ..PUBLISHED
        };
        assert_eq!(flag(refused), None);
    }
}
