//! A usage window around its reset - the port of
//! `lib/usage/pacing/engine/week-reset.ts`. No fixed number of minutes decides
//! it: everything follows the pace PADE measures off the usage readings.
//!
//! * work done matters more than going without a break: a window whose pace
//!   would spend it only a short break before its reset (the weekly one: its
//!   target) paces no one;
//! * a weekly window whose headroom is released paces no one either when its
//!   pace, held to the reset, fits in what is left;
//! * the weekly target's headroom is released once the reset is nearer than the
//!   pace would take to spend that headroom - the window is then paced to land
//!   on its limit at the reset;
//! * "what is left" allows for readings being whole percents;
//! * once a week has reset, nothing measured in the old one speaks for the new.

use crate::pacing::math::reset_time::usage_reset_time;
use crate::pacing::math::units::{BurnRate, EpochMilliseconds, Percentage, SpanMilliseconds};
use crate::pacing::math::usage_pace::{PacedWindowKind, UsageSample, WEEKLY_WINDOW_MS};
use crate::usage::{UsageWindow, UsageWindowKind};

/// A window's usage is read in whole percents.
pub const UTILIZATION_STEP: Percentage = Percentage::new(1.0);
/// How far the true use may run ahead of a reading: half its step, the most a
/// rounded reading hides.
const READING_MARGIN: Percentage = Percentage::new(0.5);
/// The longest break pacing gives a user who isn't idle: a rest between
/// stretches of work, or the wait for a reset it accepts rather than slow
/// anyone down.
pub(super) const LONGEST_BREAK_MS: SpanMilliseconds = SpanMilliseconds::from_minutes(30.0);
/// A vendor re-stamps a window's reset a little differently on each read
/// (sub-second jitter in the same window); a new window moves it by hours.
const RESET_JITTER_MS: SpanMilliseconds = SpanMilliseconds::from_minutes(1.0);

/// What is safely left of a window to spend.
#[must_use]
pub fn left_to_spend(utilization: Percentage) -> Percentage {
    let left = Percentage::FULL - utilization - READING_MARGIN;
    Percentage::new(left.get().max(0.0))
}

/// Whether two resets are of the same window - within the jitter, never by the
/// strings, which differ read to read. Resets that can't be read name the same
/// window only when their strings agree.
#[must_use]
pub fn is_same_reset(previous: Option<&str>, current: Option<&str>) -> bool {
    match (usage_reset_time(previous), usage_reset_time(current)) {
        (Some(previous), Some(current)) => (current - previous).abs() < RESET_JITTER_MS,
        _ => previous == current,
    }
}

#[derive(Clone, Copy)]
pub struct FitParams<'a> {
    pub window: &'a UsageWindow,
    pub rate: Option<BurnRate>,
    pub now: EpochMilliseconds,
}

/// Whether a window asks nothing of its account at `rate`: what is left lasts
/// until a short break before the reset - for a weekly window, what is left of
/// its target, or of the whole window once the target's headroom is released.
/// Never while the rate is unmeasured.
#[must_use]
pub fn fits_to_reset(parameters: FitParams<'_>) -> bool {
    let FitParams { window, rate, now } = parameters;
    let (Some(rate), Some(reset_at)) = (rate, usage_reset_time(window.resets_at.as_deref())) else {
        return false;
    };

    let remaining = left_to_spend(window.utilization);
    let left = reset_at - now;
    let is_judgeable = left > SpanMilliseconds::ZERO && remaining > Percentage::ZERO;
    if !is_judgeable {
        return false;
    }

    let is_weekly = window.kind == UsageWindowKind::Weekly;
    if !is_weekly {
        return rate.get() * (left - LONGEST_BREAK_MS).get() <= remaining.get();
    }

    let budget = PacedWindowKind::Weekly.budget();
    let unspent = remaining.get().min((budget - window.utilization).get());
    let is_target_lasting =
        unspent > 0.0 && rate.get() * (left - LONGEST_BREAK_MS).get() <= unspent;
    let is_released = is_headroom_released(HeadroomParams { budget, rate, left });
    is_target_lasting || (is_released && rate.get() * left.get() <= remaining.get())
}

#[derive(Debug, Clone, Copy)]
pub struct HeadroomParams {
    pub budget: Percentage,
    pub rate: BurnRate,
    /// The time left until the reset.
    pub left: SpanMilliseconds,
}

/// Whether the headroom a budget keeps is released: the reset is nearer than the
/// time the pace takes to spend that headroom.
#[must_use]
pub fn is_headroom_released(parameters: HeadroomParams) -> bool {
    let HeadroomParams { budget, rate, left } = parameters;
    let headroom = Percentage::FULL - budget;
    headroom > Percentage::ZERO && rate.get() * left.get() <= headroom.get()
}

/// Whether something noted at `time` is from the window's current run - always
/// for a window other than the weekly one.
#[must_use]
pub fn is_since_week_started(time: EpochMilliseconds, window: &UsageWindow) -> bool {
    let is_weekly = window.kind == UsageWindowKind::Weekly;
    if !is_weekly {
        return true;
    }

    usage_reset_time(window.resets_at.as_deref())
        .is_none_or(|reset_at| time >= reset_at - WEEKLY_WINDOW_MS)
}

/// The readings that speak for `window` now: a weekly one's own week only.
#[must_use]
pub fn samples_of_week(samples: &[UsageSample], window: &UsageWindow) -> Vec<UsageSample> {
    let is_weekly = window.kind == UsageWindowKind::Weekly;
    samples
        .iter()
        .filter(|sample| {
            !is_weekly || is_same_reset(sample.resets_at.as_deref(), window.resets_at.as_deref())
        })
        .cloned()
        .collect()
}
