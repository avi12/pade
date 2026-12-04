//! How vendor payloads and credential files deserialize: a field that is
//! missing, null or of another type reads as absent, so one bad field never
//! drops the rest of a reading.

use serde::de::{DeserializeOwned, Deserializer};
use serde::Deserialize;
use serde_json::Value;

/// A scalar field, or none when it is of another type.
pub(super) fn field<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let value = Value::deserialize(deserializer)?;
    Ok(Option::<T>::deserialize(value).ok().flatten())
}

/// A struct read from a JSON object only - serde would otherwise also fill one
/// from an array, position by position.
pub(super) fn object_from<T: DeserializeOwned>(value: &Value) -> Option<T> {
    value
        .is_object()
        .then(|| T::deserialize(value).ok())
        .flatten()
}

/// A whole document as `T`, empty when it is not an object.
pub(super) fn document<T: DeserializeOwned + Default>(value: &Value) -> T {
    object_from(value).unwrap_or_default()
}

/// A nested object field.
pub(super) fn object<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    Ok(object_from(&Value::deserialize(deserializer)?))
}

/// An array of objects: its readable entries, none when it is not an array.
pub(super) fn items<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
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
pub(super) struct Stated<T>(pub(super) Option<T>);

/// A [`Stated`] field.
pub(super) fn stated<'de, D, T>(deserializer: D) -> Result<Option<Stated<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    field(deserializer).map(|value| Some(Stated(value)))
}
