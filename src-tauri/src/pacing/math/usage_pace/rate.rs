//! The account's burn rate: what the working readings measure (`burn_rate`),
//! and the forecast that lifts it to what the sessions running now would spend
//! (`projected_rate`). The pace formula (`super`) is handed a rate as a `RateOf`
//! closure, so measuring the rate is a concern of its own.

use serde::{Deserialize, Serialize};

use crate::pacing::math::load_shedding::Load;
use crate::pacing::math::units::{BurnRate, EpochMilliseconds, Percentage, SpanMilliseconds};
use crate::pacing::math::week_reset::{is_same_reset, UTILIZATION_STEP};

/// Two readings further apart than this span idle time, not burn - skipped.
const MAXIMUM_SAMPLE_GAP_MS: SpanMilliseconds = SpanMilliseconds::from_minutes(5.0);
/// A burn rate needs at least this much working time behind it...
pub const MINIMUM_RATE_SPAN_MS: SpanMilliseconds = SpanMilliseconds::from_minutes(10.0);
/// ...and only this much recent working time counts toward it - long enough to
/// hold two of a window's whole-percent ticks at a slow, paced burn.
pub const RATE_HISTORY_MS: SpanMilliseconds = SpanMilliseconds::from_hours(3.0);
/// This much working time without a single tick says the burn is slower than
/// the readings can show; less says nothing yet - a whole percent can take
/// over an hour to cross at a paced burn.
const ZERO_EVIDENCE_SPAN_MS: SpanMilliseconds = SpanMilliseconds::from_hours(2.0);

/// The burn readings never reach further back than this, breaks or not.
const OLDEST_READING_MS: SpanMilliseconds = SpanMilliseconds::from_days(1.0);

/// Add a reading to a window's burn readings (oldest first), keeping them back
/// to `RATE_HISTORY_MS` of working time and no further than a day. Breaks
/// don't count against the history, as they don't count toward the rate: a
/// wall-clock cut kept work broken by breaks from ever adding up to the flat
/// stretch that measures a slow burn, so a stepped-down session never had the
/// room to step back up.
pub fn push_burn_reading(history: &mut Vec<UsageSample>, reading: UsageSample) {
    let mut working = SpanMilliseconds::ZERO;
    let mut later = reading.time;
    let mut kept = 0;
    for sample in history.iter().rev() {
        let is_past_history =
            working >= RATE_HISTORY_MS || sample.time < reading.time - OLDEST_READING_MS;
        if is_past_history {
            break;
        }

        let gap = later - sample.time;
        let is_working_stretch = gap > SpanMilliseconds::ZERO && gap <= MAXIMUM_SAMPLE_GAP_MS;
        if is_working_stretch {
            working += gap;
        }
        later = sample.time;
        kept += 1;
    }

    let forgotten = history.len().saturating_sub(kept);
    history.drain(..forgotten);
    history.push(reading);
}

/// One reading of a window's usage, taken while one of its agents was working.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSample {
    #[serde(rename = "at")]
    pub time: EpochMilliseconds,
    pub utilization: Percentage,
    #[serde(default)]
    pub resets_at: Option<String>,
}

/// How fast a window is being spent while its agents work, from consecutive
/// readings of the same window over the working time between them. The
/// readings move in whole percents, so a short span mostly reads a flat line
/// however fast the burn: it is measured tick to tick (the rise after the
/// first tick, over the working time to the last one), never faster than the
/// flat stretch since allows. `None` until enough working time is behind it,
/// and while no tick has shown in less than `ZERO_EVIDENCE_SPAN_MS` - a flat
/// line that short is no evidence of no burn.
#[must_use]
pub fn burn_rate(samples: &[UsageSample]) -> Option<BurnRate> {
    let mut spent = Percentage::ZERO;
    let mut span = SpanMilliseconds::ZERO;
    let mut first_tick_at: Option<SpanMilliseconds> = None;
    let mut last_tick_at = SpanMilliseconds::ZERO;
    let mut spent_after_first_tick = Percentage::ZERO;
    for pair in samples.windows(2) {
        let [previous, current] = pair else {
            continue;
        };

        let gap = current.time - previous.time;
        let is_working_stretch = gap > SpanMilliseconds::ZERO && gap <= MAXIMUM_SAMPLE_GAP_MS;
        let rise = current.utilization - previous.utilization;
        let is_falling = rise < Percentage::ZERO;
        let is_same_window =
            is_same_reset(previous.resets_at.as_deref(), current.resets_at.as_deref());
        let is_not_comparable = !is_same_window || !is_working_stretch || is_falling;
        if is_not_comparable {
            continue;
        }

        spent += rise;
        span += gap;
        let is_tick = rise > Percentage::ZERO;
        if !is_tick {
            continue;
        }
        if first_tick_at.is_none() {
            first_tick_at = Some(span);
        } else {
            spent_after_first_tick += rise;
            last_tick_at = span;
        }
    }

    let is_too_short = span < MINIMUM_RATE_SPAN_MS;
    if is_too_short {
        return None;
    }
    let Some(first_tick_at) = first_tick_at else {
        return (span >= ZERO_EVIDENCE_SPAN_MS).then_some(BurnRate::new(0.0));
    };

    let tick_span = last_tick_at - first_tick_at;
    let is_tick_to_tick =
        spent_after_first_tick > Percentage::ZERO && tick_span >= MINIMUM_RATE_SPAN_MS;
    let estimate = if is_tick_to_tick {
        spent_after_first_tick / tick_span
    } else {
        spent / span
    };
    // Since the first tick the window has crossed no more than what it shows,
    // and not yet the next whole percent.
    let since_first_tick = span - first_tick_at;
    let is_tick_last = since_first_tick <= SpanMilliseconds::ZERO;
    if is_tick_last {
        return Some(estimate);
    }
    let ceiling = (spent_after_first_tick + UTILIZATION_STEP) / since_first_tick;
    Some(BurnRate::new(estimate.get().min(ceiling.get())))
}

/// The slowest burn the readings can tell from none: one tick in
/// `ZERO_EVIDENCE_SPAN_MS`.
fn slowest_measurable_rate() -> BurnRate {
    UTILIZATION_STEP / ZERO_EVIDENCE_SPAN_MS
}

#[derive(Debug, Clone, Copy)]
pub struct ProjectedRateParams {
    pub measured: Option<BurnRate>,
    /// The account's burn per unit of load, measured last.
    pub rate_per_load: Option<BurnRate>,
    /// The account's working load now (`load_shedding`).
    pub load: Load,
}

/// How far the load forecast may lift a measured burn - load and burn are only
/// loosely tied, and an unbounded forecast once stopped sessions until the
/// weekly reset.
const MAXIMUM_PROJECTED_RISE: f64 = 3.0;

/// An account's pace as its agents run now: the measured burn, raised to what
/// the sessions working now would spend at the burn per unit of load measured
/// last, at most `MAXIMUM_PROJECTED_RISE` times the measured burn - so a
/// session starting on, or switching to, a dear model counts at once. A
/// measured zero only says the burn is below what whole-percent readings show,
/// so the cap counts it as that slowest measurable burn rather than silencing
/// the forecast. Either alone when the other is unknown; `None` when both are.
#[must_use]
pub fn projected_rate(parameters: ProjectedRateParams) -> Option<BurnRate> {
    let ProjectedRateParams {
        measured,
        rate_per_load,
        load,
    } = parameters;
    let forecast = rate_per_load.map(|rate| BurnRate::new(rate.get() * load.get()));
    match (measured, forecast) {
        (Some(measured), Some(forecast)) => {
            let ceiling =
                measured.get().max(slowest_measurable_rate().get()) * MAXIMUM_PROJECTED_RISE;
            Some(BurnRate::new(
                measured.get().max(forecast.get()).min(ceiling),
            ))
        }
        (measured, forecast) => measured.or(forecast),
    }
}
