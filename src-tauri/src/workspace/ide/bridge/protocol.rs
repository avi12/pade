//! The IDE bridge wire: newline-delimited UTF-8 JSON, one object per line, one
//! handshake and at most one submit per connection.
//!
//! Editors consume it (the code walkthrough extensions), so its shapes are a
//! contract: the handshake (`Opening` / `Greeting`) is
//! frozen across versions, everything after it is versioned by
//! [`PROTOCOL_VERSION`]. The tests assert the exact JSON.

use serde::{Deserialize, Serialize};

/// The version of everything after the handshake, and of the discovery file.
pub(crate) const PROTOCOL_VERSION: u32 = 1;

/// The longest line either side sends; a longer one ends the connection. A
/// full-size text, JSON-escaped, still fits.
pub(crate) const MAXIMUM_LINE_BYTES: usize = 512 * 1024;

/// The longest text a submit may carry, in UTF-8 bytes.
pub(crate) const MAXIMUM_TEXT_BYTES: usize = 64 * 1024;

/// The first message on every connection, from the editor. Frozen.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Opening {
    /// Open the bridge with the token from the discovery file.
    Hello {
        protocol_version: u32,
        token: String,
    },
}

/// PADE's answer to a valid `Hello`. Frozen. A wrong token gets no answer.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Greeting {
    /// The editor may send its submit.
    Welcome { protocol_version: u32 },
    /// PADE speaks `protocol_version`; the connection ends.
    VersionMismatch { protocol_version: u32 },
}

/// What the editor asks; `request_id` is its own and is echoed.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Request {
    /// Type `text` into session `session_id` and submit it.
    Submit {
        request_id: u64,
        session_id: String,
        text: String,
    },
}

/// How a submit ended.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Reply {
    /// Pasted into the session's composer and submitted.
    Delivered { request_id: u64 },
    /// No live session has that id; the editor drops its link.
    SessionGone { request_id: u64 },
    /// Refused or not typed, and why.
    Failed {
        request_id: u64,
        reason: FailureReason,
    },
}

/// Why a submit failed: a closed set on both sides, grown only with a version.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum FailureReason {
    /// The text is over [`MAXIMUM_TEXT_BYTES`].
    TooLarge,
    /// The text is blank or holds a control character.
    InvalidText,
    /// The window did not answer in time, or typing failed.
    NotDelivered,
}

/// Whether `character` may be typed: no control character but newline and
/// tab, so a text can never end the bracketed paste it arrives in or type a key
/// sequence into the agent.
fn is_typeable(character: char) -> bool {
    !character.is_control() || matches!(character, '\n' | '\t')
}

/// Why `text` may not be typed, `None` when it may.
pub(crate) fn refusal_of(text: &str) -> Option<FailureReason> {
    let is_too_large = text.len() > MAXIMUM_TEXT_BYTES;
    if is_too_large {
        return Some(FailureReason::TooLarge);
    }
    let is_blank = text.trim().is_empty();
    let is_typeable_text = text.chars().all(is_typeable);
    let is_invalid = is_blank || !is_typeable_text;
    if is_invalid {
        return Some(FailureReason::InvalidText);
    }
    None
}

#[cfg(test)]
mod tests {
    use crate::workspace::ide::bridge::protocol::*;

    const REQUEST_ID: u64 = 1;
    const SESSION_ID: &str = "session-1794300102495-3";

    fn wire<T: Serialize>(message: &T) -> String {
        serde_json::to_string(message).expect("serializable")
    }

    #[test]
    fn the_handshake_keeps_its_frozen_wire_shape() {
        let hello: Opening =
            serde_json::from_str(r#"{"type":"hello","protocolVersion":1,"token":"d5bf"}"#)
                .expect("parsable");
        assert_eq!(
            hello,
            Opening::Hello {
                protocol_version: 1,
                token: "d5bf".into()
            }
        );
        assert_eq!(
            wire(&Greeting::Welcome {
                protocol_version: PROTOCOL_VERSION
            }),
            r#"{"type":"welcome","protocolVersion":1}"#
        );
        assert_eq!(
            wire(&Greeting::VersionMismatch {
                protocol_version: 2
            }),
            r#"{"type":"versionMismatch","protocolVersion":2}"#
        );
    }

    #[test]
    fn a_submit_reads_from_the_editors_line() {
        let submit: Request = serde_json::from_str(
            r#"{"type":"submit","requestId":1,"sessionId":"session-1794300102495-3","text":"why does this retry twice?\nsee line 40"}"#,
        )
        .expect("parsable");
        assert_eq!(
            submit,
            Request::Submit {
                request_id: REQUEST_ID,
                session_id: SESSION_ID.into(),
                text: "why does this retry twice?\nsee line 40".into()
            }
        );
    }

    #[test]
    fn replies_keep_their_wire_shape() {
        assert_eq!(
            wire(&Reply::Delivered {
                request_id: REQUEST_ID
            }),
            r#"{"type":"delivered","requestId":1}"#
        );
        assert_eq!(
            wire(&Reply::SessionGone {
                request_id: REQUEST_ID
            }),
            r#"{"type":"sessionGone","requestId":1}"#
        );
        let reasons = [
            (FailureReason::TooLarge, "tooLarge"),
            (FailureReason::InvalidText, "invalidText"),
            (FailureReason::NotDelivered, "notDelivered"),
        ];
        for (reason, name) in reasons {
            assert_eq!(
                wire(&Reply::Failed {
                    request_id: REQUEST_ID,
                    reason
                }),
                format!(r#"{{"type":"failed","requestId":1,"reason":"{name}"}}"#)
            );
        }
    }

    #[test]
    fn text_is_typed_only_when_printable_and_within_the_cap() {
        assert_eq!(refusal_of("fix this\n\twith care"), None);
        assert_eq!(refusal_of("   \n"), Some(FailureReason::InvalidText));
        assert_eq!(
            refusal_of("end the paste \u{1b}[201~"),
            Some(FailureReason::InvalidText)
        );
        assert_eq!(refusal_of("a\rb"), Some(FailureReason::InvalidText));
        assert_eq!(refusal_of("a\u{7f}"), Some(FailureReason::InvalidText));
        let oversized = "x".repeat(MAXIMUM_TEXT_BYTES + 1);
        assert_eq!(refusal_of(&oversized), Some(FailureReason::TooLarge));
        assert_eq!(refusal_of(&"x".repeat(MAXIMUM_TEXT_BYTES)), None);
    }
}
