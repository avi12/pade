//! Data formats and checked values: JSON and JSONC files, lenient readers for
//! payloads PADE doesn't own, text encodings, digests and validated newtypes.

pub(crate) mod digest;
pub(crate) mod encoding;
pub(crate) mod file_lock;
pub(crate) mod json;
pub(crate) mod lenient;
pub(crate) mod validated;
