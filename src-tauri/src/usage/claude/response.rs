//! What Claude's usage and prepaid-credits endpoints answer, and what it reads as.

use crate::pacing::math::units::Percentage;
use crate::usage::claude::humanize_key;
use crate::usage::readings::{
    CreditBalance, CreditsState, UsageWindow, UsageWindowKind, CREDITS_KEY,
};
use crate::util::lenient::{self, Stated};
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::{Map, Value};

/// The response key holding the per-model caps.
const LIMITS_KEY: &str = "limits";

/// The usage response. Its window names are an open set, so the top level stays
/// a map and each entry is read into the shape its key calls for.
#[derive(Deserialize, Default)]
#[serde(transparent)]
pub(in crate::usage) struct ClaudeUsage(Map<String, Value>);

impl ClaudeUsage {
    fn extra_usage(&self) -> Option<ExtraUsage> {
        self.0.get(CREDITS_KEY).and_then(lenient::object_from)
    }
}

/// A top-level entry that is window-shaped.
#[derive(Deserialize)]
struct NamedWindow {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    utilization: Option<f64>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    resets_at: Option<String>,
}

/// The pay-as-you-go usage credits ("extra usage") block.
#[derive(Deserialize)]
struct ExtraUsage {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    is_enabled: Option<bool>,
    /// Named and null means uncapped; named with a value means capped.
    #[serde(default, deserialize_with = "lenient::stated")]
    monthly_limit: Option<Stated<IgnoredAny>>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    utilization: Option<f64>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    spend_limit_reached: Option<bool>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    disabled_reason: Option<String>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    used_credits: Option<f64>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    decimal_places: Option<u32>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    currency: Option<String>,
}

impl ExtraUsage {
    /// Whether a monthly cap is set, or `None` when the block doesn't say.
    fn has_cap(&self) -> Option<bool> {
        self.monthly_limit
            .as_ref()
            .map(|Stated(limit)| limit.is_some())
    }
}

/// One `limits[]` row.
#[derive(Deserialize)]
struct LimitRow {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    percent: Option<f64>,
    #[serde(default, deserialize_with = "lenient::object")]
    scope: Option<LimitScope>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    resets_at: Option<String>,
}

#[derive(Deserialize)]
struct LimitScope {
    #[serde(default, deserialize_with = "lenient::object")]
    model: Option<ScopedModel>,
}

#[derive(Deserialize)]
struct ScopedModel {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    display_name: Option<String>,
}

/// The credits state an account response describes, or `None` when it carries no
/// credits object at all (a Claude response that omits it).
pub(in crate::usage) fn credits_state(response: &ClaudeUsage) -> Option<CreditsState> {
    let credits = response.extra_usage()?;
    if !credits.is_enabled? {
        return Some(CreditsState::Off);
    }

    let is_cap_spent = credits
        .utilization
        .is_some_and(|utilization| utilization >= Percentage::FULL.get());
    let is_spend_limit_reached = credits.spend_limit_reached.unwrap_or(false);
    let is_held_back = credits.disabled_reason.is_some();
    let is_blocked = is_cap_spent || is_spend_limit_reached || is_held_back;
    if is_blocked {
        return Some(CreditsState::Unavailable);
    }
    Some(CreditsState::Available)
}

/// The `prepaid/credits` response.
#[derive(Deserialize, Default)]
pub(in crate::usage) struct PrepaidCredits {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    currency: Option<String>,
    #[serde(default, deserialize_with = "lenient::object")]
    balance: Option<PrepaidBalance>,
}

/// Where a prepaid balance response states its amount - in money, or in credits.
#[derive(Deserialize)]
struct PrepaidBalance {
    #[serde(default, deserialize_with = "lenient::object")]
    money: Option<MinorAmount>,
    #[serde(default, deserialize_with = "lenient::object")]
    credits: Option<MinorAmount>,
}

#[derive(Deserialize)]
struct MinorAmount {
    amount_minor: i32,
    exponent: u32,
}

/// The prepaid balance a `prepaid/credits` response describes: its minor-unit
/// amount scaled by its own exponent, in its currency. `None` for any other shape.
pub(in crate::usage) fn credit_balance(response: &PrepaidCredits) -> Option<CreditBalance> {
    let currency = response.currency.clone()?;
    let balance = response.balance.as_ref()?;
    let amount = [&balance.money, &balance.credits]
        .into_iter()
        .flatten()
        .find_map(|entry| {
            let exponent = i32::try_from(entry.exponent).ok()?;
            Some(major_units(f64::from(entry.amount_minor), exponent))
        })?;
    Some(CreditBalance { amount, currency })
}

/// An amount in minor units (cents) as major units (dollars), scaled by the
/// currency's own `exponent` of ten.
fn major_units(minor_units: f64, exponent: i32) -> f64 {
    const DECIMAL_BASE: f64 = 10.0;
    minor_units / DECIMAL_BASE.powi(exponent)
}

/// What usage credits have cost this month, when they are on with no monthly
/// cap: `used_credits` in minor units, scaled by the response's own
/// `decimal_places`. `None` while a cap is set - its percentage says it - and
/// for any other shape.
pub(in crate::usage) fn uncapped_credits_spend(response: &ClaudeUsage) -> Option<CreditBalance> {
    let credits = response.extra_usage()?;
    let is_enabled = credits.is_enabled?;
    let has_cap = credits.has_cap()?;
    let is_nothing_to_check = !is_enabled || has_cap;
    if is_nothing_to_check {
        return None;
    }

    // Sent as a float ("29025.0"), though it counts whole minor units.
    let minor_units = credits.used_credits?;
    let exponent = i32::try_from(credits.decimal_places?).ok()?;
    Some(CreditBalance {
        amount: major_units(minor_units, exponent),
        currency: credits.currency?,
    })
}

/// Every rate-limit window the account response carries, in a stable order: the
/// named top-level windows (`five_hour`, `seven_day`, and any others the endpoint
/// adds) followed by the per-model caps under `limits[]`. Whatever the API returns
/// - nothing is invented.
pub(in crate::usage) fn collect_windows(response: &ClaudeUsage) -> Vec<UsageWindow> {
    let mut windows: Vec<UsageWindow> = response
        .0
        .iter()
        .filter_map(|(key, value)| named_window(key, value))
        .chain(model_windows(response))
        .collect();
    windows.sort_by_key(|window| window.kind.order());
    windows
}

/// An extra-usage cap nothing has been spent against: the endpoint sends
/// `utilization: null` until the first charge, but the cap is real and the
/// meter should show it at 0%. A cap-less (uncapped) account is shown by its
/// spend instead (`uncapped_credits_spend`).
fn unspent_credits_cap(key: &str, value: &Value) -> Option<Percentage> {
    let is_credits = key == CREDITS_KEY;
    let credits: ExtraUsage = lenient::object_from(value)?;
    let is_unspent_cap = is_credits && credits.is_enabled? && credits.has_cap()?;
    is_unspent_cap.then_some(Percentage::ZERO)
}

/// A top-level entry as a window when it is window-shaped - an object carrying a
/// numeric `utilization`. Non-window fields (`limits`, the plan, an error blob)
/// have no `utilization`, so they fall away here.
fn named_window(key: &str, value: &Value) -> Option<UsageWindow> {
    let window: NamedWindow = lenient::object_from(value)?;
    let utilization = window
        .utilization
        .map(Percentage::new)
        .or_else(|| unspent_credits_cap(key, value))?;
    Some(UsageWindow {
        key: key.to_string(),
        kind: UsageWindowKind::from_window_key(key),
        label: humanize_key(key),
        utilization,
        resets_at: window.resets_at,
    })
}

/// The per-model caps under `limits[]` - each row scoped to a named model
/// (`scope.model.display_name`), which both identifies it as a per-model window
/// and skips the unscoped session/weekly rows the array may also carry. Every
/// window is surfaced as-is - the frontend (`usage-groups.ts`) shows them all,
/// including any still at 0%.
fn model_windows(response: &ClaudeUsage) -> Vec<UsageWindow> {
    response
        .0
        .get(LIMITS_KEY)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|row| model_window(lenient::object_from(row)?))
        .collect()
}

/// One `limits[]` row as a per-model window, when it is scoped to a named model.
fn model_window(row: LimitRow) -> Option<UsageWindow> {
    let utilization = Percentage::new(row.percent?);
    let name = row.scope?.model?.display_name?;
    Some(UsageWindow {
        key: name.clone(),
        kind: UsageWindowKind::Model,
        label: name,
        utilization,
        resets_at: row.resets_at,
    })
}
