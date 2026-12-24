//! Reading the known shape out of files and payloads PADE doesn't own: a part
//! shaped some other way is set aside instead of failing the whole parse. Each
//! reader's name says what it keeps and what it reads instead.

use crate::util::read_json;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// `Known` when the value has that shape, `Other` for anything else.
#[derive(Debug, Deserialize)]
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

/// A field as `T`, `None` when it has another shape. A struct is also filled
/// from an array, position by position - [`object`] refuses that.
pub(crate) fn known_or_none<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Lenient::deserialize(deserializer)?.known())
}

/// A list's items of the expected shape; anything but a list is empty.
pub(crate) fn known_items<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    let items: Option<Vec<Lenient<T>>> = known_or_none(deserializer)?;
    Ok(items
        .into_iter()
        .flatten()
        .filter_map(Lenient::known)
        .collect())
}

/// A field as `T`, `T`'s default when it has another shape.
pub(crate) fn or_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned + Default,
{
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// A struct read from a JSON object only - serde would otherwise also fill one
/// from an array, position by position.
pub(crate) fn object_from<T: DeserializeOwned>(value: &Value) -> Option<T> {
    value
        .is_object()
        .then(|| T::deserialize(value).ok())
        .flatten()
}

/// A whole document as `T`, `T`'s default when it is not an object.
pub(crate) fn object_or_default<T: DeserializeOwned + Default>(value: &Value) -> T {
    object_from(value).unwrap_or_default()
}

/// A nested object field, read from an object only.
pub(crate) fn object<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    Ok(object_from(&Value::deserialize(deserializer)?))
}

/// An array's entries that are readable objects; anything but an array is empty.
pub(crate) fn object_items<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let value = Value::deserialize(deserializer)?;
    Ok(value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(object_from)
        .collect())
}

/// A field the document names, holding its value when that is a readable one -
/// for where naming it at all means something. Absent is `None` on the field.
pub(crate) struct Stated<T>(pub(crate) Option<T>);

/// A [`Stated`] field. Unlike [`known_or_none`], `null` never reaches `T`, so a
/// `T` that would take it (`IgnoredAny`) still tells null from a value.
pub(crate) fn stated<'de, D, T>(deserializer: D) -> Result<Option<Stated<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let value = Value::deserialize(deserializer)?;
    Ok(Some(Stated(Option::deserialize(value).ok().flatten())))
}

/// A flag set by a key merely being there, `null` included.
pub(crate) fn is_present<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    IgnoredAny::deserialize(deserializer)?;
    Ok(true)
}

/// A JSON file as `T`, `None` when it can't be read or isn't one.
pub(crate) fn read_as<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_value(read_json(path)?).ok()
}
