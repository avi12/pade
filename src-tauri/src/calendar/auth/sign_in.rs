//! One sign-in with the user's client to a grant: open Google in the
//! system browser, wait for the redirect, exchange the code.

use std::sync::atomic::AtomicBool;
use std::time::Duration;

use serde::Serialize;

use crate::calendar::auth::client::Client;
use crate::calendar::auth::grant::Grant;
use crate::calendar::auth::loopback::{Loopback, WaitError};
use crate::calendar::auth::oauth::{exchange_code, Attempt};
use crate::calendar::web::{CalendarProblem, Web};

/// How long the browser has to come back.
const SIGN_IN_WAIT: Duration = Duration::from_mins(5);

/// How a connect ended, as the card is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ConnectOutcome {
    Connected,
    Cancelled,
    /// The `.env` has no client.
    Unconfigured,
    /// The system browser could not be opened.
    NoBrowser,
    TimedOut,
    Declined,
    /// The loopback listener could not be used.
    NoListener,
    Offline,
    /// Google would not trade the code for a token.
    Refused,
    NotSaved,
}

impl From<WaitError> for ConnectOutcome {
    fn from(error: WaitError) -> Self {
        match error {
            WaitError::Cancelled => Self::Cancelled,
            WaitError::TimedOut => Self::TimedOut,
            WaitError::Declined => Self::Declined,
            WaitError::Listener => Self::NoListener,
        }
    }
}

impl From<CalendarProblem> for ConnectOutcome {
    fn from(problem: CalendarProblem) -> Self {
        match problem {
            CalendarProblem::Offline => Self::Offline,
            _ => Self::Refused,
        }
    }
}

pub(in crate::calendar) fn sign_in(
    web: &impl Web,
    client: &Client,
    open_browser: impl FnOnce(String) -> bool,
    is_cancelled: &AtomicBool,
) -> Result<Grant, ConnectOutcome> {
    let loopback = Loopback::bind()?;
    let redirect_uri = loopback.redirect_uri();
    let attempt = Attempt::new().ok_or(ConnectOutcome::Refused)?;
    let url = attempt.authorization_url(client, &redirect_uri)?;
    if !open_browser(url) {
        return Err(ConnectOutcome::NoBrowser);
    }

    let code = loopback.wait_for_code(&attempt.state, SIGN_IN_WAIT, is_cancelled)?;
    Ok(exchange_code(web, client, &code, &attempt, &redirect_uri)?)
}
