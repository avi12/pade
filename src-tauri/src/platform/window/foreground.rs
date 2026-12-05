//! Whether the agents dashboard is what the user is looking at - the condition
//! for spending anything on it.

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::platform::window::DASHBOARD_LABEL;

/// What Windows says about the dashboard window.
#[derive(Debug, Clone, Copy)]
struct Standing {
    is_visible: bool,
    is_minimized: bool,
    /// The window in front of every app's windows. Tauri's `is_focused` is not
    /// this: the `WebView2` child holds the keyboard focus, not the window.
    is_foreground: bool,
}

impl Standing {
    fn is_in_front(self) -> bool {
        self.is_visible && !self.is_minimized && self.is_foreground
    }
}

/// A probe that fails counts against the dashboard.
fn standing(window: &WebviewWindow) -> Standing {
    Standing {
        is_visible: window.is_visible().unwrap_or(false),
        is_minimized: window.is_minimized().unwrap_or(true),
        is_foreground: is_foreground(window),
    }
}

#[cfg(windows)]
fn is_foreground(window: &WebviewWindow) -> bool {
    window
        .hwnd()
        .is_ok_and(|handle| user_presence::is_foreground_window(handle.0.addr()))
}

#[cfg(not(windows))]
fn is_foreground(window: &WebviewWindow) -> bool {
    window.is_focused().unwrap_or(false)
}

/// Whether the dashboard is open, on screen and in front. It asks the window
/// itself, so call it off the main thread.
pub(crate) fn is_dashboard_in_front(app: &AppHandle) -> bool {
    app.get_webview_window(DASHBOARD_LABEL)
        .is_some_and(|window| standing(&window).is_in_front())
}

#[cfg(test)]
mod tests {
    use crate::platform::window::foreground::Standing;

    const IN_FRONT: Standing = Standing {
        is_visible: true,
        is_minimized: false,
        is_foreground: true,
    };

    #[test]
    fn a_dashboard_on_screen_and_in_front_counts() {
        assert!(IN_FRONT.is_in_front());
    }

    #[test]
    fn a_hidden_dashboard_does_not_count() {
        let standing = Standing {
            is_visible: false,
            ..IN_FRONT
        };
        assert!(!standing.is_in_front());
    }

    #[test]
    fn a_minimized_dashboard_does_not_count() {
        let standing = Standing {
            is_minimized: true,
            ..IN_FRONT
        };
        assert!(!standing.is_in_front());
    }

    #[test]
    fn a_dashboard_behind_another_window_does_not_count() {
        let standing = Standing {
            is_foreground: false,
            ..IN_FRONT
        };
        assert!(!standing.is_in_front());
    }
}
