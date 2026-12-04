//! The usage-pacing formula - the port of `lib/usage/pacing/engine/usage-pace.ts`,
//! pure so every rule is tested on its own and against the TypeScript's own
//! output (`fixtures/usage_pace.json`).
//!
//! Pacing spreads what is left of a window over the time left until it resets,
//! and slows an account only as much as that takes, from the first percent on -
//! there is no usage level below which it looks away. Each paced window answers
//! one question: what share of its current spend can the account keep?
//!
//! * `affordable = (budget - used) / time left`
//! * `allowance = min(ALLOWANCE, max(0, ALLOWANCE - (used - even spend so far)))`
//! * `may spend = affordable + allowance / payout time`
//! * `keep = may spend / pace`
//!
//! The budget is the whole of a session window, but the weekly one keeps
//! `WEEKLY_HEADROOM` spare: its even spend climbs to 90% by the reset, not 100%.
//!
//! The allowance is the room for bursts. An even spend climbs through nights and
//! breaks while nothing is spent, so idle hours refill it (up to `ALLOWANCE`),
//! and every rise in usage drains it. One session's burst fits in it and slows
//! nothing; several sessions bursting at once drain it within hours, and the
//! keep share slides down toward what lasts to the reset.
//!
//! Below `SLOW_DOWN_KEEP` a window is over pace; a paused session is ready once
//! its keep share reaches 1; a stepped-down one can afford its dearer choice
//! again once the keep share is well above it (`STEP_UP_KEEP`). Around a reset
//! the pace decides (`week_reset`): a window it lasts out paces no one (the
//! weekly one only once its headroom is released), and one released that it
//! doesn't is paced to land on its limit.

mod forecast;
mod rhythm;

pub use forecast::{
    is_forecast_over_pace, pace_forecasts, PaceForecast, PaceForecasts, PaceForecastsParams,
};
pub use rhythm::{
    is_out_of_room, is_short_of_stretch, slow_rest_until, work_rhythm, SlowRestParams, WorkRhythm,
};

use serde::{Deserialize, Serialize};

use crate::pacing::load_shedding::Load;
use crate::pacing::reset_time::usage_reset_time;
use crate::pacing::units::{BurnRate, EpochMilliseconds, Fraction, Percentage, SpanMilliseconds};
use crate::pacing::week_reset::{fits_to_reset, FitParams};
use crate::pacing::week_reset::{
    is_headroom_released, is_same_reset, left_to_spend, HeadroomParams, UTILIZATION_STEP,
};
use crate::usage::{AccountUsage, UsageWindow, UsageWindowKind};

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
/// How long a weekly window runs, start to reset.
pub const WEEKLY_WINDOW_MS: SpanMilliseconds = SpanMilliseconds::from_days(7.0);
/// How long a session window runs, start to reset.
const SESSION_WINDOW_MS: SpanMilliseconds = SpanMilliseconds::from_hours(5.0);
/// How much of the weekly window pacing keeps spare at the end of the week, for
/// whatever comes up late.
const WEEKLY_HEADROOM: Percentage = Percentage::new(10.0);
/// The burst allowance: how far ahead of an even spend a window may run, in
/// percent of the window, before the overspend has to be paid back.
const ALLOWANCE_PERCENTAGE: Percentage = Percentage::new(10.0);
/// The allowance is paid out over this share of the window - eight hours of a
/// week, a quarter of an hour of a session window.
const PAYOUT_SHARE: f64 = 8.0 / (7.0 * 24.0);
/// Under this keep share a window is over pace - a little slack, so the jitter
/// of whole-percent readings doesn't slow anything.
pub const SLOW_DOWN_KEEP: Fraction = Fraction::new(0.95);
/// A stepped-down session steps back up only once its account could keep this
/// much more than it spends - clear of what one step saves, so it doesn't
/// see-saw.
const STEP_UP_KEEP: Fraction = Fraction::new(1.3);
/// Halvings that find when a paused session is back on pace - a week down to
/// well under a second.
const READY_SEARCH_STEPS: u32 = 40;

/// The windows pacing watches. A window of another kind (a per-model cap, extra
/// usage) is never paced.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PacedWindowKind {
    Session,
    Weekly,
}

impl PacedWindowKind {
    /// Every paced kind, in the order a plan reports them.
    pub const ALL: [Self; 2] = [Self::Session, Self::Weekly];

    /// The paced kind a window kind is, or `None` for one pacing never watches.
    #[must_use]
    pub const fn from_window_kind(kind: UsageWindowKind) -> Option<Self> {
        match kind {
            UsageWindowKind::Session => Some(Self::Session),
            UsageWindowKind::Weekly => Some(Self::Weekly),
            UsageWindowKind::Model | UsageWindowKind::Credits | UsageWindowKind::Opaque => None,
        }
    }

    /// How long a window of this kind runs, start to reset - the length its even
    /// spend and its allowance's payout are drawn over.
    #[must_use]
    pub const fn window_length(self) -> SpanMilliseconds {
        match self {
            Self::Session => SESSION_WINDOW_MS,
            Self::Weekly => WEEKLY_WINDOW_MS,
        }
    }

    /// How much of a window of this kind pacing spreads to its reset: all of a
    /// session window, the weekly one less its headroom.
    #[must_use]
    pub fn budget(self) -> Percentage {
        match self {
            Self::Session => Percentage::FULL,
            Self::Weekly => Percentage::FULL - WEEKLY_HEADROOM,
        }
    }
}

/// The pace each window's account is measured at, or `None` while it isn't
/// measured yet.
pub type RateOf<'a> = &'a dyn Fn(&UsageWindow) -> Option<BurnRate>;

/// A window's reset, or `None` while the vendor states none (or states one that
/// can't be read).
#[must_use]
pub fn reset_time_of(window: &UsageWindow) -> Option<EpochMilliseconds> {
    usage_reset_time(window.resets_at.as_deref())
}

/// The paced windows an account reports, in `PacedWindowKind::ALL` order - a plan
/// without a session limit (Claude Ultra) reports only its weekly one. Every
/// paced window while there is no reading, since nothing says which the plan has.
#[must_use]
pub fn reported_paced_kinds(account: Option<&AccountUsage>) -> Vec<PacedWindowKind> {
    let Some(account) = account else {
        return PacedWindowKind::ALL.to_vec();
    };

    PacedWindowKind::ALL
        .into_iter()
        .filter(|kind| {
            account
                .windows
                .iter()
                .any(|window| PacedWindowKind::from_window_kind(window.kind) == Some(*kind))
        })
        .collect()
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

/// A paced window while it still paces: its kind, its reset and when it runs
#[derive(Debug, Clone, Copy)]
struct PacedWindow {
    kind: PacedWindowKind,
    reset_at: EpochMilliseconds,
}

/// The paced window, or `None` for an unpaced kind or a reset unknown or past.
fn paced_window(window: &UsageWindow, now: EpochMilliseconds) -> Option<PacedWindow> {
    let kind = PacedWindowKind::from_window_kind(window.kind)?;
    let reset_at = reset_time_of(window)?;
    (reset_at > now).then_some(PacedWindow { kind, reset_at })
}

#[derive(Debug, Clone, Copy)]
struct SpendAt {
    used: Percentage,
    /// The pace the account is measured at.
    rate: BurnRate,
    moment: EpochMilliseconds,
}

impl PacedWindow {
    fn is_released(self, rate: BurnRate, moment: EpochMilliseconds) -> bool {
        is_headroom_released(HeadroomParams {
            budget: self.kind.budget(),
            rate,
            left: self.reset_at - moment,
        })
    }

    fn payout_span(self) -> SpanMilliseconds {
        self.kind.window_length() * PAYOUT_SHARE
    }

    /// Whether the window is in its last run: its headroom released, or its
    /// reset too near for a burst allowance to be paid back.
    fn is_final_stretch(self, rate: BurnRate, now: EpochMilliseconds) -> bool {
        self.reset_at - now <= self.payout_span() || self.is_released(rate, now)
    }

    /// What the window lets its account spend (see the top of this file).
    fn may_spend_at(self, spend: SpendAt) -> BurnRate {
        let SpendAt { used, rate, moment } = spend;
        let length = self.kind.window_length();
        let left_time = self.reset_at - moment;
        let landing = left_to_spend(used) / left_time;
        if self.is_released(rate, moment) {
            return landing;
        }

        let elapsed = (moment - (self.reset_at - length))
            .longer(SpanMilliseconds::ZERO)
            .shorter(length);
        let budget = self.kind.budget();
        let even = Percentage::new(budget.get() * (elapsed / length));
        let allowance = ALLOWANCE_PERCENTAGE
            .get()
            .min((ALLOWANCE_PERCENTAGE - (used - even)).get().max(0.0));
        let left = Percentage::new((budget - used).get().max(0.0));
        let affordable = left / left_time;
        let payout = Percentage::new(allowance) / self.payout_span();
        let may_spend = (affordable.get() + payout.get()).max(0.0);
        // With no time left to pay the allowance back, never past what lands on
        // the limit at the reset.
        let is_payable = left_time > self.payout_span();
        if is_payable {
            BurnRate::new(may_spend)
        } else {
            BurnRate::new(may_spend.min(landing.get()))
        }
    }
}

/// A paced window weighed against the pace its account is measured at, now.
#[derive(Clone, Copy)]
struct PaceCheck<'a> {
    paced: PacedWindow,
    window: &'a UsageWindow,
    rate: BurnRate,
    now: EpochMilliseconds,
}

impl PaceCheck<'_> {
    /// The share of its spend the window lets its account keep now: 1 is exactly
    /// on pace, under it the account must shed the rest, over it there is room
    /// to spare. Infinite while nothing is spent.
    fn keep(self) -> Fraction {
        if !self.rate.is_positive() {
            return Fraction::new(f64::INFINITY);
        }

        let may_spend = self.paced.may_spend_at(self.spend_at(self.now));
        Fraction::new(may_spend / self.rate)
    }

    fn spend_at(self, moment: EpochMilliseconds) -> SpendAt {
        SpendAt {
            used: self.window.utilization,
            rate: self.rate,
            moment,
        }
    }

    /// The keep share a person reads: never under 1 for a window whose pace
    /// lasts to its reset, which paces no one.
    fn forecast_keep(self) -> Fraction {
        let keep = self.keep();
        let is_raised = self.fits() && keep < Fraction::WHOLE;
        if is_raised {
            Fraction::WHOLE
        } else {
            keep
        }
    }

    fn fits(self) -> bool {
        fits_to_reset(FitParams {
            window: self.window,
            rate: Some(self.rate),
            now: self.now,
        })
    }

    /// When the window would let its account spend at its pace again if its
    /// agents stopped now - its even spend climbing back toward what is used.
    /// Its reset when that never comes first.
    fn ready_time(self) -> EpochMilliseconds {
        let is_ready_at = |moment| self.paced.may_spend_at(self.spend_at(moment)) >= self.rate;
        if is_ready_at(self.now) {
            return self.now;
        }

        let mut early = self.now;
        let mut late = self.paced.reset_at;
        for _ in 0..READY_SEARCH_STEPS {
            let middle = EpochMilliseconds::new(early.get().midpoint(late.get()));
            if is_ready_at(middle) {
                late = middle;
            } else {
                early = middle;
            }
        }

        late
    }
}

/// The window that keeps an account's spend the least.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingWindow {
    pub kind: PacedWindowKind,
    pub window: UsageWindow,
    /// The pace the account is measured at.
    pub rate: BurnRate,
    /// The share of that pace the window lets the account keep.
    pub keep: Fraction,
    /// When the session may go on: once the window lets it spend at its pace.
    pub ready_at: EpochMilliseconds,
    /// When the reset is close enough for the session to continue on its own.
    pub continue_at: EpochMilliseconds,
}

#[derive(Clone, Copy)]
pub struct AssessPaceParams<'a> {
    pub account: Option<&'a AccountUsage>,
    pub now: EpochMilliseconds,
    /// A paused session is held until its keep share is back to 1.
    pub is_paused: bool,
    pub rate_of: RateOf<'a>,
}

/// Judge an account's pace, each paced window by its keep share at its pace
/// (`rate_of`). A window is over pace under `SLOW_DOWN_KEEP` - or, for a paused
/// session, until it is back to 1. The window that keeps the least is the one
/// reported: its keep share, when the session may go on (`ready_at`) and when
/// the reset is close enough to continue on its own (`continue_at`). `None` when
/// no window holds it - or none is measured yet.
#[must_use]
pub fn assess_pace(parameters: AssessPaceParams<'_>) -> Option<BindingWindow> {
    let AssessPaceParams {
        account,
        now,
        is_paused,
        rate_of,
    } = parameters;
    let mut binding: Option<BindingWindow> = None;
    for window in &account?.windows {
        let (Some(paced), Some(rate)) = (paced_window(window, now), rate_of(window)) else {
            continue;
        };

        let check = PaceCheck {
            paced,
            window,
            rate,
            now,
        };
        if check.fits() {
            continue;
        }

        let keep = check.keep();
        let is_held_to_whole = is_paused || paced.is_final_stretch(rate, now);
        let threshold = if is_held_to_whole {
            Fraction::WHOLE
        } else {
            SLOW_DOWN_KEEP
        };
        let keeps_least = binding.as_ref().is_none_or(|holding| keep < holding.keep);
        let is_better_candidate = keep < threshold && keeps_least;
        if is_better_candidate {
            binding = Some(BindingWindow {
                kind: paced.kind,
                window: window.clone(),
                rate,
                keep,
                ready_at: check.ready_time(),
                continue_at: paced.reset_at,
            });
        }
    }

    binding
}

#[derive(Clone, Copy)]
pub struct HasRoomParams<'a> {
    pub account: Option<&'a AccountUsage>,
    pub now: EpochMilliseconds,
    pub rate_of: RateOf<'a>,
}

/// Whether an account could afford a dearer effort or model again: every paced
/// window keeps well above its spend (`STEP_UP_KEEP`). A window with no measured
/// pace yet can't vouch for it.
#[must_use]
pub fn has_room_to_spare(parameters: HasRoomParams<'_>) -> bool {
    let HasRoomParams {
        account,
        now,
        rate_of,
    } = parameters;
    let Some(account) = account else {
        return false;
    };

    account.windows.iter().all(|window| {
        let Some(paced) = paced_window(window, now) else {
            return true;
        };

        rate_of(window).is_some_and(|rate| {
            let check = PaceCheck {
                paced,
                window,
                rate,
                now,
            };
            check.keep() >= STEP_UP_KEEP
        })
    })
}

#[cfg(test)]
mod tests;
