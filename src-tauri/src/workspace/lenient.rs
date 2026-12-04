//! Reading the known shape out of a file PADE doesn't own: a part shaped some
//! other way is set aside instead of failing the whole parse.

use serde::de::IgnoredAny;
use serde::Deserialize;
use std::collections::BTreeMap;

/// `Known` when the value has that shape, `Other` for anything else.
#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum Lenient<Known> {
    Known(Known),
    Other(IgnoredAny),
}

impl<Known> Lenient<Known> {
    pub(crate) fn known(self) -> Option<Known> {
        match self {
            Self::Known(known) => Some(known),
            Self::Other(_) => None,
        }
    }
}

/// An object (a JSON object, a TOML table) keyed by names that aren't fixed.
pub(crate) type LenientMap<Entry> = Lenient<BTreeMap<String, Entry>>;
