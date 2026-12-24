//! The optional Google Calendar connection: when the primary calendar is busy,
//! for presence (`crate::presence`) to count as away.
//!
//! Two halves, each in its own folder: `auth/` signs in - `client` reads the
//! user's OAuth client from their `.env`, `secret` types every id and token,
//! `oauth` and `redirect` the sign-in's requests and answer, `loopback` and
//! `sign_in` its flow, `grant` the sealed refresh token, `account` connect and
//! disconnect - and `read/` reads the calendar - `free_busy` the busy times,
//! `event_link` the address of the next event, `profile` who is connected,
//! `schedule` when to read and `sync` the task that does. At the top, `web` is
//! the HTTP seam both use, `connection` the state in memory, `status` what
//! windows are told and `commands` what they ask. Nothing here logs a token, a
//! code or a secret.

mod auth;
pub(crate) mod commands;
mod connection;
mod read;
mod status;
#[cfg(test)]
mod tests;
mod web;

use tauri::{AppHandle, Manager};

use crate::calendar::connection::{Calendar, Connection};

/// Manage the connection and start syncing it.
pub(crate) fn init(app: &AppHandle) {
    app.manage(Calendar::new(Connection::unread()));
    tauri::async_runtime::spawn(read::sync::run(app.clone()));
}
