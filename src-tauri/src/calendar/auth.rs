//! Signing in to Google Calendar: the user's OAuth client, the loopback
//! sign-in flow, the sealed refresh token, and connecting or disconnecting the
//! account.

pub(super) mod account;
pub(super) mod client;
pub(super) mod grant;
pub(super) mod loopback;
pub(super) mod oauth;
pub(super) mod redirect;
pub(super) mod secret;
pub(super) mod sign_in;
