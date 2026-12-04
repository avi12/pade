//! A window's label, as the webview names another window.

use crate::terminal::requests::{check_length, checked_text};
use crate::util::validated::Refusal;

/// Longer than any label PADE gives a window.
const MAXIMUM_LABEL_BYTES: usize = 128;
/// What Tauri allows in a label besides ASCII letters and digits.
const LABEL_PUNCTUATION: &[char] = &['-', '/', ':', '_'];

fn check_window_label(value: &str) -> Result<(), Refusal> {
    if value.is_empty() {
        return Err(Refusal::Empty);
    }
    let is_label_text = value.chars().all(|character| {
        character.is_ascii_alphanumeric() || LABEL_PUNCTUATION.contains(&character)
    });
    if !is_label_text {
        return Err(Refusal::ForbiddenCharacter);
    }
    check_length(value, MAXIMUM_LABEL_BYTES)
}

checked_text!(
    /// A window label in Tauri's own alphabet - not necessarily an open window.
    WindowLabel,
    check_window_label
);
