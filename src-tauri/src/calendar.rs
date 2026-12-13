//! The optional Google Calendar connection: when the primary calendar is busy,
//! for presence (`crate::presence`) to count as away.
//!
//! One concern each: `client` reads the user's OAuth client from their `.env`,
//! `secret` types every id and token, `web` is the HTTP seam, `oauth` and
//! `redirect` the sign-in's requests and answer, `loopback` and `sign_in` its
//! flow, `grant` the sealed refresh token, `free_busy` the busy times, `event_link` the address of the next event, `profile` who is connected,
//! `schedule` when to read, `sync` the task that does, `connection` the state in
//! memory, `account` connect and disconnect, `status` what windows are told and
//! `commands` what they ask. Nothing here logs a token, a code or a secret.

mod account;
mod client;
pub(crate) mod commands;
mod connection;
mod event_link;
mod free_busy;
mod grant;
mod loopback;
mod oauth;
mod profile;
mod redirect;
mod schedule;
mod secret;
mod sign_in;
mod status;
mod sync;
#[cfg(test)]
mod tests;
mod web;

use tauri::{AppHandle, Manager};

use crate::calendar::connection::{Calendar, Connection};

/// Manage the connection and start syncing it.
pub(crate) fn init(app: &AppHandle) {
    app.manage(Calendar::new(Connection::unread()));
    tauri::async_runtime::spawn(sync::run(app.clone()));
}
