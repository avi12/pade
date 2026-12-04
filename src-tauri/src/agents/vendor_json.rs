//! Serde helpers for files and payloads other programs write: a field of an
//! unexpected shape reads as absent, so one surprise never costs the rest.

use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Deserializer};
use std::path::Path;

/// A value of the expected shape, or anything else.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(crate) enum Lenient<Value> {
    Known(Value),
    Other(IgnoredAny),
}

impl<Value> Lenient<Value> {
    pub(crate) fn known(self) -> Option<Value> {
        match self {
            Self::Known(value) => Some(value),
            Self::Other(_) => None,
        }
    }
}

/// `deserialize_with` for an optional field: `None` when it has another shape.
pub(crate) fn lenient<'de, Source, Value>(source: Source) -> Result<Option<Value>, Source::Error>
where
    Source: Deserializer<'de>,
    Value: Deserialize<'de>,
{
    Ok(Lenient::deserialize(source)?.known())
}

/// `deserialize_with` for a list: items of another shape are skipped, and
/// anything but a list is empty.
pub(crate) fn lenient_list<'de, Source, Item>(source: Source) -> Result<Vec<Item>, Source::Error>
where
    Source: Deserializer<'de>,
    Item: Deserialize<'de>,
{
    let items: Option<Vec<Lenient<Item>>> = lenient(source)?;
    Ok(items
        .into_iter()
        .flatten()
        .filter_map(Lenient::known)
        .collect())
}

/// `deserialize_with` for a flag set by a key merely being there, `null`
/// included.
pub(crate) fn is_present<'de, Source>(source: Source) -> Result<bool, Source::Error>
where
    Source: Deserializer<'de>,
{
    IgnoredAny::deserialize(source)?;
    Ok(true)
}

/// A JSON file as `Value`, `None` when it can't be read or isn't one.
pub(crate) fn read_as<Value: DeserializeOwned>(path: &Path) -> Option<Value> {
    serde_json::from_value(crate::util::read_json(path)?).ok()
}
