//! What each session spends of its account, and what slowing one takes - the
//! port of `lib/usage/pacing/engine/load-shedding.ts`.
//!
//! Each session's load is estimated from what drives its spend, or measured
//! where the agent's own transcripts say what it spent:
//!
//! `load = model price * effort weight * working share * (1 + subagents)`
//!
//! The estimate is rescaled onto the measured sessions' scale
//! (`measured_per_estimated`) so both kinds of load share one account. What the
//! account may not keep is shared out evenly (`water_level`): every session may
//! spend up to the same level, and each one above it sheds `1 - its keep share`,
//! by stepping its effort and then its model down to the cheapest it has, and
//! resting only once it is already there - the cheaper choices come first
//! because they keep the session working where a rest stops it.

use std::iter::Sum;
use std::ops::{Add, Mul};

use serde::{Deserialize, Serialize};

use crate::agents::running_model::ModelChoice;
use crate::pacing::math::model_label::{effort_step, EffortQuery};
use crate::pacing::math::token_price::price_ratio;
use crate::pacing::math::units::{EpochMilliseconds, Fraction};
use crate::pacing::math::usage_pace::work_rhythm;

/// An effort ladder spans these weights, lowest level to highest - more effort
/// means more thinking tokens on the same model.
const LOWEST_EFFORT_WEIGHT: f64 = 0.5;
const HIGHEST_EFFORT_WEIGHT: f64 = 1.5;
/// A model with no effort, or a level no ladder knows, sits at the middle.
const MIDDLE_EFFORT_WEIGHT: f64 = 1.0;

/// What a choice costs per working minute, relative to the others.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(transparent)]
pub struct CostWeight(f64);

impl CostWeight {
    #[must_use]
    pub const fn get(self) -> f64 {
        self.0
    }
}

/// How many times one cost holds another.
impl std::ops::Div for CostWeight {
    type Output = f64;

    fn div(self, other: Self) -> f64 {
        self.0 / other.0
    }
}

/// How much of an account's spend a session (or one of its subagents) drives, on
/// one scale for the whole account.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Load(f64);

impl Load {
    pub const ZERO: Self = Self(0.0);

    #[must_use]
    pub const fn new(load: f64) -> Self {
        Self(load)
    }

    #[must_use]
    pub const fn get(self) -> f64 {
        self.0
    }
}

impl Add for Load {
    type Output = Self;

    fn add(self, other: Self) -> Self {
        Self(self.0 + other.0)
    }
}

impl Sum for Load {
    fn sum<Loads: Iterator<Item = Self>>(loads: Loads) -> Self {
        loads.fold(Self::ZERO, Add::add)
    }
}

/// A share of a load.
impl Mul<Fraction> for Load {
    type Output = Self;

    fn mul(self, share: Fraction) -> Self {
        Self(self.0 * share.get())
    }
}

/// A share of a load, from the share's side.
impl Mul<Load> for Fraction {
    type Output = Load;

    fn mul(self, load: Load) -> Load {
        Load(self.get() * load.0)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CostWeightParams<'a> {
    pub choice: &'a ModelChoice,
    /// The model's own effort levels from its agent's catalog, when known.
    pub ladder: &'a [String],
}

/// What a choice costs per working minute, relative to the others: the model's
/// price tier, scaled by where its effort sits on its ladder.
#[must_use]
pub fn cost_weight(parameters: CostWeightParams<'_>) -> CostWeight {
    let CostWeightParams { choice, ladder } = parameters;
    let model = choice.model.as_deref().unwrap_or("");
    let tier_weight = price_ratio(model);
    let place = choice.effort.as_deref().and_then(|effort| {
        effort_step(EffortQuery {
            model,
            effort,
            ladder,
        })
    });
    let Some(place) = place else {
        return CostWeight(tier_weight * MIDDLE_EFFORT_WEIGHT);
    };

    let has_several_steps = place.steps > 1;
    let height = if has_several_steps {
        f64::from(place.step - 1) / f64::from(place.steps - 1)
    } else {
        1.0
    };
    CostWeight(
        tier_weight
            * (LOWEST_EFFORT_WEIGHT + height * (HIGHEST_EFFORT_WEIGHT - LOWEST_EFFORT_WEIGHT)),
    )
}

#[derive(Debug, Clone, Copy)]
pub struct SessionLoadParams {
    pub cost: CostWeight,
    /// How much of the recent time it spent working, 0 to 1.
    pub working_share: Fraction,
    /// The subagents it runs right now, each spending on the same account.
    pub subagents: u32,
}

/// A session's estimated share-driver of its account's spend.
#[must_use]
pub fn session_load(parameters: SessionLoadParams) -> Load {
    let SessionLoadParams {
        cost,
        working_share,
        subagents,
    } = parameters;
    Load(cost.get() * working_share.get() * (1.0 + f64::from(subagents)))
}

/// A session's load both ways: what its transcripts measured and what the
/// estimate says.
#[derive(Debug, Clone, Copy)]
pub struct LoadPair {
    pub measured: Load,
    pub estimated: Load,
}

/// How much measured load one unit of estimated load stands for, over the
/// sessions both measured and estimated - so a session nothing measured yet joins
/// the measured ones on their scale. 1 while nothing is measured.
#[must_use]
pub fn measured_per_estimated(sessions: &[LoadPair]) -> f64 {
    let measured: Load = sessions.iter().map(|session| session.measured).sum();
    let estimated: Load = sessions.iter().map(|session| session.estimated).sum();
    let is_comparable = measured > Load::ZERO && estimated > Load::ZERO;
    if is_comparable {
        return measured.get() / estimated.get();
    }

    1.0
}

/// The fraction of its spend an account must shed: what its binding window
/// doesn't let it keep (`usage_pace`), at most all of it - `None` when it is
/// already on pace.
#[must_use]
pub fn shed_fraction(keep: Fraction) -> Option<Fraction> {
    let fraction = 1.0 - keep.get();
    (fraction > 0.0).then(|| Fraction::new(fraction.min(1.0)))
}

/// Whether an effort or model step is worth taking: pacing spends its cheaper
/// choices before it rests, stepping effort then model down a notch at a time,
/// so any step that saves something is taken while one is left - however much
/// of the shed it covers, since even a partial step keeps the session working.
#[must_use]
pub fn saves_load(saving: Fraction) -> bool {
    saving.get() > 0.0
}

#[derive(Debug, Clone, Copy)]
pub struct StepSavings {
    pub effort_saving: Fraction,
    pub model_saving: Fraction,
}

/// Whether a session still has an effort or model step to take before it must
/// rest - a rest is only for a session already at its cheapest model and lowest
/// effort, with no step left to save anything.
#[must_use]
pub fn has_step_left(savings: StepSavings) -> bool {
    let StepSavings {
        effort_saving,
        model_saving,
    } = savings;
    saves_load(effort_saving) || saves_load(model_saving)
}

#[derive(Debug, Clone, Copy)]
pub struct BetweenRestsParams {
    pub rest_ended_at: Option<EpochMilliseconds>,
    /// The share of its spend the session keeps.
    pub keep: Fraction,
    pub now: EpochMilliseconds,
}

/// Whether a session's last rest ended too recently for another: a rest right
/// after one ended would buy a "continue" only to cut off the first thing it
/// started, so it works its rhythm's stretch first. Idle time since counts, it
/// spends nothing - and a session that never rested may rest at once.
#[must_use]
pub fn is_between_rests(parameters: BetweenRestsParams) -> bool {
    let BetweenRestsParams {
        rest_ended_at,
        keep,
        now,
    } = parameters;
    rest_ended_at.is_some_and(|ended| now - ended < work_rhythm(keep).stretch)
}

/// A stepped-down session that could step back up, and the load that would add.
#[derive(Debug, Clone, PartialEq)]
pub struct RestoreCandidate<Id> {
    pub id: Id,
    pub load: Load,
}

/// The stepped-down session to step back up first: the one adding the least load
/// back, so the account climbs back as gently as it came down. The first of
/// equals wins.
pub fn lightest_to_restore<Id: Clone>(candidates: &[RestoreCandidate<Id>]) -> Option<Id> {
    let mut lightest: Option<&RestoreCandidate<Id>> = None;
    for candidate in candidates {
        if lightest.is_none_or(|current| candidate.load < current.load) {
            lightest = Some(candidate);
        }
    }

    lightest.map(|candidate| candidate.id.clone())
}

#[cfg(test)]
mod tests {
    use crate::pacing::math::load_shedding::*;

    const HEAVY_LOAD: f64 = 3000.0;
    const MEDIUM_LOAD: f64 = 1000.0;
    const LIGHT_LOAD: f64 = 500.0;
    const HIGH_COST: f64 = 5.0;
    const LOWER_COST: f64 = 4.0;
    const QUARTER_SHARE: f64 = 0.25;
    const LONE_LOAD: f64 = 9.0;
    const SMALL_SAVING: f64 = 0.2;
    const LARGE_SAVING: f64 = 0.5;

    fn weight(model: &str, effort: Option<&str>) -> CostWeight {
        cost_weight(CostWeightParams {
            choice: &ModelChoice {
                model: Some(model.to_string()),
                effort: effort.map(ToString::to_string),
            },
            ladder: &[],
        })
    }

    #[test]
    fn a_dearer_tier_costs_more_than_a_cheaper_one_at_the_same_effort() {
        let opus = weight("claude-opus-5-5", Some("high"));
        let sonnet = weight("claude-sonnet-5-5", Some("high"));
        let haiku = weight("claude-haiku-5-5", Some("high"));
        assert!(opus > sonnet);
        assert!(sonnet > haiku);
    }

    #[test]
    fn the_tiers_price_by_their_long_context_list_price_ratio() {
        let haiku = weight("claude-haiku-5-5", None);
        assert!((weight("claude-sonnet-5-5", None) / haiku - 4.0).abs() < f64::EPSILON);
        assert!((weight("claude-opus-5-5", None) / haiku - 8.0).abs() < f64::EPSILON);
        assert!((weight("claude-fable-5-1", None) / haiku - 20.0).abs() < f64::EPSILON);
    }

    #[test]
    fn more_effort_costs_more_than_less_on_the_same_model() {
        assert!(weight("claude-opus-5-5", Some("max")) > weight("claude-opus-5-5", Some("low")));
    }

    #[test]
    fn an_unknown_model_and_effort_sit_at_the_middle() {
        assert_eq!(
            weight("mystery-model", None),
            weight("claude-sonnet-5-5", None)
        );
    }

    #[test]
    fn an_estimate_scales_onto_what_the_measured_sessions_burn() {
        let scale = measured_per_estimated(&[
            LoadPair {
                measured: Load::new(HEAVY_LOAD),
                estimated: Load::new(2.0),
            },
            LoadPair {
                measured: Load::new(MEDIUM_LOAD),
                estimated: Load::new(2.0),
            },
        ]);
        assert!((scale - 1000.0).abs() < f64::EPSILON);
    }

    #[test]
    fn an_estimate_stays_as_it_is_while_nothing_is_measured() {
        assert!((measured_per_estimated(&[]) - 1.0).abs() < f64::EPSILON);
        let none_comparable = measured_per_estimated(&[LoadPair {
            measured: Load::new(LIGHT_LOAD),
            estimated: Load::ZERO,
        }]);
        assert!((none_comparable - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn a_session_load_grows_with_each_subagent_the_session_runs() {
        let load = |subagents| {
            session_load(SessionLoadParams {
                cost: CostWeight(HIGH_COST),
                working_share: Fraction::WHOLE,
                subagents,
            })
        };
        assert_eq!(load(3), Load::new(load(0).get() * 4.0));
    }

    #[test]
    fn a_session_load_weighs_by_how_much_of_the_time_it_works() {
        let load = session_load(SessionLoadParams {
            cost: CostWeight(LOWER_COST),
            working_share: Fraction::new(QUARTER_SHARE),
            subagents: 0,
        });
        assert_eq!(load, Load::new(1.0));
    }

    #[test]
    fn a_shed_asks_for_what_the_account_may_not_keep() {
        let fraction = shed_fraction(Fraction::new(QUARTER_SHARE)).expect("over pace");
        assert!((fraction.get() - 0.75).abs() < 1e-9);
    }

    #[test]
    fn a_shed_asks_for_at_most_everything_and_nothing_on_pace() {
        assert_eq!(shed_fraction(Fraction::new(-0.5)), Some(Fraction::WHOLE));
        assert_eq!(shed_fraction(Fraction::WHOLE), None);
        assert_eq!(shed_fraction(Fraction::new(1.7)), None);
    }

    #[test]
    fn has_a_step_left_while_either_saves_anything_however_small() {
        let step_left = |effort, model| {
            has_step_left(StepSavings {
                effort_saving: Fraction::new(effort),
                model_saving: Fraction::new(model),
            })
        };
        assert!(step_left(SMALL_SAVING, 0.0));
        assert!(step_left(0.0, LARGE_SAVING));
        assert!(!step_left(0.0, 0.0));
    }

    #[test]
    fn restores_the_lightest_session_first() {
        let heavy_and_light = [
            RestoreCandidate {
                id: "heavy",
                load: Load::new(LONE_LOAD),
            },
            RestoreCandidate {
                id: "light",
                load: Load::new(2.0),
            },
        ];
        assert_eq!(lightest_to_restore(&heavy_and_light), Some("light"));
    }

    #[test]
    fn has_nothing_to_restore_when_no_session_is_stepped_down() {
        assert_eq!(lightest_to_restore::<&str>(&[]), None);
    }
}
