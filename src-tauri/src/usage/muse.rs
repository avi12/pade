//! Muse Code usage adapter: the allowance `muse usage --json` prints.

use crate::agents::ID_MUSE;
use crate::pacing::math::units::Percentage;
use crate::usage::cli::CliUsage;
use crate::usage::plan_label;
use crate::usage::readings::{AccountUsage, BillingAccount, NoReadingReason, UsageWindow};
use crate::usage::window_time::{
    humanize_window_seconds, unix_seconds_to_iso8601, window_kind_for_duration,
    FIVE_HOUR_WINDOW_SECONDS, SECONDS_PER_MINUTE, WEEKLY_WINDOW_SECONDS,
};
use crate::util::lenient;
use serde::Deserialize;
use std::time::Duration;

// ---------------------------------------------------------------------------
// Muse Code usage. Muse Code 1.4.13 added `muse usage --json`, which prints the
// subscription allowance - the 5-hour window, the rolling weekly window and the
// plan tier - without running a model turn (changelog:
// https://dev.meta.ai/docs/muse-code/changelog; plans:
// https://dev.meta.ai/docs/muse-code/subscriptions). The CLI itself refreshes
// it at most once a minute, and wherever it keeps the login (a file or the OS
// keychain) is its own business. We deliberately do not call the endpoint
// underneath (`api.meta.ai/muse-code/key`): every call there mints a fresh API
// key.
// ---------------------------------------------------------------------------

const MUSE_PLAN: &str = "Muse";
const MUSE_USAGE_SOURCE: &str = "cli:muse usage";
/// The allowance's two windows: the 5-hour block and the rolling week.
const MUSE_SESSION_KEY: &str = "window";
const MUSE_WEEKLY_KEY: &str = "weekly";
const MILLISECONDS_PER_SECOND: i64 = 1_000;

/// How `muse usage --json` is run, and what it prints when it can't answer.
/// One network refresh at most, so 15 seconds is plenty.
pub(super) const MUSE_USAGE: CliUsage = CliUsage {
    agent_id: ID_MUSE,
    arguments: &["usage", "--json"],
    timeout: Duration::from_secs(15),
    failures: &[
        ("not logged in", NoReadingReason::SignedOut),
        ("no meta-account login", NoReadingReason::SignedOut),
        ("no longer valid", NoReadingReason::SignInExpired),
        ("credential_rejected", NoReadingReason::SignInExpired),
        // Pay-as-you-go, or no subscription: there is no allowance to read.
        ("no subscription allowance", NoReadingReason::NoSource),
    ],
};

/// What `muse usage --json` prints.
#[derive(Deserialize, Default)]
pub(super) struct MuseUsage {
    #[serde(default, deserialize_with = "lenient::object")]
    allowance: Option<MuseAllowance>,
}

#[derive(Deserialize)]
struct MuseAllowance {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    tier: Option<String>,
    #[serde(default, deserialize_with = "lenient::object")]
    window: Option<MuseWindow>,
    #[serde(default, deserialize_with = "lenient::object")]
    weekly: Option<MuseWindow>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MuseWindow {
    used_percent: f64,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    resets_at_ms: Option<i64>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    window_duration_mins: Option<i64>,
}

pub(super) fn fetch_muse_account_usage() -> Result<AccountUsage, NoReadingReason> {
    muse_account_usage(&MUSE_USAGE.fetch()?)
}

/// The account a `muse usage --json` object describes: `allowance.window` (the
/// 5-hour block) and `allowance.weekly`, each `{ usedPercent, resetsAtMs }`,
/// under the plan's `tier`. An object with no allowance belongs to an account
/// without a subscription - no usage source.
pub(super) fn muse_account_usage(response: &MuseUsage) -> Result<AccountUsage, NoReadingReason> {
    let allowance = response
        .allowance
        .as_ref()
        .ok_or(NoReadingReason::NoSource)?;
    let windows: Vec<UsageWindow> = [
        (MUSE_SESSION_KEY, &allowance.window),
        (MUSE_WEEKLY_KEY, &allowance.weekly),
    ]
    .into_iter()
    .filter_map(|(key, window)| Some(muse_window(key, window.as_ref()?)))
    .collect();
    let tier = allowance.tier.as_deref().filter(|tier| !tier.is_empty());
    let has_nothing_to_report = windows.is_empty() && tier.is_none();
    if has_nothing_to_report {
        return Err(NoReadingReason::Unreachable);
    }

    Ok(AccountUsage {
        windows,
        plan: plan_label(MUSE_PLAN, tier),
        source: MUSE_USAGE_SOURCE.to_string(),
        account: Some(BillingAccount::Meta),
        ..AccountUsage::default()
    })
}

/// One Muse allowance window, classified by its length: `window` is the
/// documented 5-hour block and `weekly` the rolling week, unless the window
/// states another length (`windowDurationMins`, which `muse serve` reports).
/// `usedPercent` is the server's own figure and may pass 100.
fn muse_window(key: &str, window: &MuseWindow) -> UsageWindow {
    let resets_at = window
        .resets_at_ms
        .map(|milliseconds| unix_seconds_to_iso8601(milliseconds / MILLISECONDS_PER_SECOND));
    let is_weekly_key = key == MUSE_WEEKLY_KEY;
    let documented_seconds = if is_weekly_key {
        WEEKLY_WINDOW_SECONDS
    } else {
        FIVE_HOUR_WINDOW_SECONDS
    };
    let seconds = window
        .window_duration_mins
        .map_or(documented_seconds, |minutes| minutes * SECONDS_PER_MINUTE);
    UsageWindow {
        key: format!("muse_{key}"),
        kind: window_kind_for_duration(seconds),
        label: humanize_window_seconds(seconds),
        utilization: Percentage::new(window.used_percent),
        resets_at,
    }
}
