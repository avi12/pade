//! The shape of what the chat hub sends back, as far as a reply needs it.

use serde::Deserialize;

use crate::agents::vendor_json::{is_present, lenient, lenient_list};

/// One `SignalR` message from the hub.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct Frame {
    #[serde(rename = "type", deserialize_with = "lenient")]
    pub(super) kind: Option<u64>,
    #[serde(deserialize_with = "lenient")]
    pub(super) item: Option<Item>,
}

/// A finished `chat` call's outcome.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct Item {
    #[serde(deserialize_with = "lenient")]
    pub(super) result: Option<Outcome>,
    #[serde(deserialize_with = "lenient_list")]
    pub(super) messages: Vec<ChatMessage>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Outcome {
    #[serde(default, deserialize_with = "lenient")]
    pub(super) value: Option<String>,
    #[serde(default, deserialize_with = "lenient_list")]
    pub(super) metering_information: Vec<Meter>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Meter {
    #[serde(default, deserialize_with = "lenient")]
    pub(super) has_access: Option<bool>,
    #[serde(default, deserialize_with = "lenient")]
    pub(super) remaining_allowance: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ChatMessage {
    #[serde(default, deserialize_with = "lenient")]
    pub(super) author: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub(super) text: Option<String>,
    /// A progress note, hint or other message that isn't the answer.
    #[serde(default, rename = "messageType", deserialize_with = "is_present")]
    pub(super) is_typed: bool,
}
