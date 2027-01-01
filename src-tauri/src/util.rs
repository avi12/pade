//! Small cross-cutting helpers shared by multiple modules (DRY). Each concern lives in its own
//! module, grouped into `execution` (threads, processes, executables, registry) and `data`
//! (JSON, encodings, digests, validated values); this file re-exports them so every caller
//! keeps the one `util::` path.

mod data;
mod execution;
mod files;
mod ipc;
mod paths;
mod project_encoding;
#[cfg(test)]
mod tests;
mod time;

pub(crate) use self::data::digest::{instance_key, short_digest};
pub(crate) use self::data::encoding::{
    base64_encode, base64_url_encode, lowercase_hex, percent_decode, percent_encode,
};
pub(crate) use self::data::file_lock::with_file_lock;
pub(crate) use self::data::json::json_string_field;
pub(crate) use self::data::json::{read_json, read_jsonc, write_atomically, write_json_atomically};
pub(crate) use self::data::{lenient, validated};
pub(crate) use self::execution::blocking::{off_worker, off_worker_or_default};
pub(crate) use self::execution::concurrent::{joined, map_concurrently, map_then_in_order};
pub(crate) use self::execution::executables::{find_in, is_on_path, resolve, search_directories};
pub(crate) use self::execution::latest::{LatestSlot, Requests};
pub(crate) use self::execution::process::{capture_within, COMMAND_SHELL, COMMAND_SHELL_RUN_FLAG};
pub(crate) use self::execution::process::{
    command, exits_successfully_within, shell_command, spawn_detached, succeeds_within,
};
#[cfg(windows)]
pub(crate) use self::execution::registry::{registry_query, registry_string};
pub(crate) use self::files::{newest_in_tail, write_if_stale};
pub(crate) use self::ipc::{
    owner_access, OwnerAccess, MAXIMUM_PATH_BYTES, MAXIMUM_SESSION_ID_BYTES,
};
pub(crate) use self::paths::{comparable_path, same_path};
pub(crate) use self::paths::{
    home_directory, is_noise_directory, pade_data_directory, BUILD_OUTPUT_DIRECTORIES,
};
pub(crate) use self::project_encoding::encode_project;
pub(crate) use self::time::{
    days_since_epoch, duration_from_milliseconds, milliseconds_since_unix_epoch, now_milliseconds,
    since_unix_epoch, whole_milliseconds,
};
