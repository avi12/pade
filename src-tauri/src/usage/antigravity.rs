//! Antigravity usage adapter: the quota `agy usage --json` prints.

use crate::agents::ID_ANTIGRAVITY;
use crate::pacing::math::units::Percentage;
use crate::usage::cli::CliUsage;
use crate::usage::readings::{
    AccountUsage, BillingAccount, NoReadingReason, UsageWindow, UsageWindowKind,
};
use crate::usage::window_time::{
    humanize_window_seconds, window_kind_for_duration, FIVE_HOUR_WINDOW_SECONDS,
    WEEKLY_WINDOW_SECONDS,
};
use crate::usage::ANTIGRAVITY_PLAN;
use crate::util::lenient;
use serde::Deserialize;
use std::time::Duration;

// ---------------------------------------------------------------------------
// Antigravity usage. The CLI's own `agy usage --json` prints, per model group
// (Gemini; Claude and GPT), a weekly and a 5-hour bucket as the fraction still
// remaining. We run that command instead of calling the private endpoint
// underneath it, so the CLI keeps owning the login and its refresh.
// ---------------------------------------------------------------------------

/// How `agy usage --json` is run, and what it prints when it can't answer:
/// anything but a missing login is transient. One network refresh at most, so
/// 15 seconds is plenty.
const ANTIGRAVITY_USAGE: CliUsage = CliUsage {
    agent_id: ID_ANTIGRAVITY,
    arguments: &["usage", "--json"],
    timeout: Duration::from_secs(15),
    failures: &[
        ("not logged in", NoReadingReason::SignedOut),
        ("sign in", NoReadingReason::SignedOut),
    ],
};
const ANTIGRAVITY_USAGE_SOURCE: &str = "cli:agy usage";
/// The `window` values a bucket names.
const WEEKLY_BUCKET: &str = "weekly";
const FIVE_HOUR_BUCKET: &str = "5h";
/// A bucket that has not started a window reports the Unix epoch as its reset.
const UNSET_RESET_YEAR_PREFIX: &str = "1970-";
/// Percent in a whole quota, to turn a remaining fraction into a used percent.
const PERCENT_SCALE: f64 = 100.0;
/// The product suffix every group name carries ("Gemini Models").
const GROUP_NAME_SUFFIX: &str = " models";

/// What `agy usage --json` prints.
#[derive(Deserialize, Default)]
pub(super) struct AntigravityUsage {
    #[serde(default, deserialize_with = "lenient::object")]
    command: Option<AntigravityCommand>,
}

#[derive(Deserialize, Default)]
struct AntigravityCommand {
    #[serde(default, deserialize_with = "lenient::object")]
    data: Option<AntigravityData>,
}

#[derive(Deserialize, Default)]
struct AntigravityData {
    #[serde(default)]
    groups: Vec<AntigravityGroup>,
}

#[derive(Deserialize)]
struct AntigravityGroup {
    name: String,
    #[serde(default)]
    buckets: Vec<AntigravityBucket>,
}

#[derive(Deserialize)]
struct AntigravityBucket {
    window: String,
    remaining_fraction: f64,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    reset_time: Option<String>,
}

pub(super) fn fetch_antigravity_account_usage() -> Result<AccountUsage, NoReadingReason> {
    antigravity_account_usage(&ANTIGRAVITY_USAGE.fetch()?)
}

/// The account a `agy usage --json` object describes: one weekly and one 5-hour
/// window per model group. An object with no buckets is not a usage response.
pub(super) fn antigravity_account_usage(
    response: &AntigravityUsage,
) -> Result<AccountUsage, NoReadingReason> {
    let groups = response
        .command
        .as_ref()
        .and_then(|command| command.data.as_ref())
        .map_or_default(|data| data.groups.as_slice());
    let windows: Vec<UsageWindow> = groups
        .iter()
        .enumerate()
        .flat_map(|(i, group)| {
            let is_headline_group = i == 0;
            group
                .buckets
                .iter()
                .filter_map(move |bucket| antigravity_window(group, bucket, is_headline_group))
        })
        .collect();
    if windows.is_empty() {
        return Err(NoReadingReason::Unreachable);
    }

    Ok(AccountUsage {
        windows,
        plan: ANTIGRAVITY_PLAN.to_string(),
        source: ANTIGRAVITY_USAGE_SOURCE.to_string(),
        account: Some(BillingAccount::Google),
        ..AccountUsage::default()
    })
}

/// One bucket as a window, labelled by its group ("Gemini Weekly"). A bucket
/// naming a window length PADE doesn't know is skipped.
fn antigravity_window(
    group: &AntigravityGroup,
    bucket: &AntigravityBucket,
    is_headline_group: bool,
) -> Option<UsageWindow> {
    let seconds = match bucket.window.as_str() {
        WEEKLY_BUCKET => WEEKLY_WINDOW_SECONDS,
        FIVE_HOUR_BUCKET => FIVE_HOUR_WINDOW_SECONDS,
        _ => return None,
    };
    let lowercase_name = group.name.to_lowercase();
    let group_label = lowercase_name
        .strip_suffix(GROUP_NAME_SUFFIX)
        .map_or(group.name.as_str(), |stripped| {
            &group.name[..stripped.len()]
        });
    let resets_at = bucket
        .reset_time
        .clone()
        .filter(|reset| !reset.starts_with(UNSET_RESET_YEAR_PREFIX));
    Some(UsageWindow {
        key: format!(
            "antigravity_{}_{}",
            group_label.to_lowercase().replace(' ', "_"),
            bucket.window
        ),
        // The meter keys a limit by its kind's name, so only the headline group
        // takes the weekly / session kinds; the others are per-model windows,
        // each named by its own label.
        kind: if is_headline_group {
            window_kind_for_duration(seconds)
        } else {
            UsageWindowKind::Model
        },
        label: format!("{group_label} {}", humanize_window_seconds(seconds)),
        utilization: Percentage::new((1.0 - bucket.remaining_fraction) * PERCENT_SCALE),
        resets_at,
    })
}
