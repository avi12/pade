//! Reading an adapter's stored sign-in: the credentials file and the fields a usable login must carry.

use crate::usage::readings::NoReadingReason;
use crate::util::lenient;
use crate::util::read_json;
use serde::de::DeserializeOwned;
use std::path::PathBuf;

/// A credentials file an adapter reads, parsed - or [`NoReadingReason::SignedOut`]
/// when it is missing or unreadable, which is what a CLI that never signed in
/// (or signed out) leaves behind.
pub(super) fn read_sign_in<SignIn: DeserializeOwned + Default>(
    path: Option<PathBuf>,
) -> Result<SignIn, NoReadingReason> {
    path.as_deref()
        .and_then(read_json)
        .map(|json| lenient::object_or_default(&json))
        .ok_or(NoReadingReason::SignedOut)
}

/// A string the sign-in must carry (the token, the account id); its absence
/// means there is no usable sign-in.
pub(super) fn sign_in_field(value: Option<String>) -> Result<String, NoReadingReason> {
    value
        .filter(|value| !value.is_empty())
        .ok_or(NoReadingReason::SignedOut)
}

/// A usage endpoint's body. One that isn't JSON is not a usage response - the
/// vendor didn't answer usably.
pub(super) fn parse_usage_body<Body: DeserializeOwned + Default>(
    body: &str,
) -> Result<Body, NoReadingReason> {
    serde_json::from_str(body)
        .map(|json| lenient::object_or_default(&json))
        .map_err(|_| NoReadingReason::Unreachable)
}
