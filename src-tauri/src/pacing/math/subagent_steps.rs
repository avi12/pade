//! The steps usage pacing takes on one running subagent - the port of
//! `lib/usage/pacing/engine/subagent-steps.ts`. A subagent works inside its parent's
//! turn, so the parent's between-turn steps never reach it; the agent's own hook
//! does, before every tool call the subagent makes. Its steps, cheapest first:
//!
//! * gate - held a few seconds before each of its tool calls. A subagent spends
//!   in short cycles of one model reply and one tool call, so a hold of h
//!   seconds on a cycle of c cuts its rate by h / (c + h). The hold is sized to
//!   the share its session must shed, and follows that share up and down, up to
//!   a bound well inside the hook's own timeout.
//! * wrap up - still over at the longest hold, its next tool call is refused with
//!   "finish now with what you have and report back", so it returns.
//!
//! A session shedding `NO_SPAWN_SHED` or more may not start a subagent at all. A
//! session at or under its account's level is not held. As room comes back each
//! hold halves, and goes once it is shorter than the shortest; a subagent told to
//! wrap up is finishing and is let be.

use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};

use crate::pacing::math::units::Fraction;

/// A subagent's typical cycle of one reply and one tool call, in seconds.
const TOOL_CYCLE_SECONDS: f64 = 20.0;
/// Easing divides a hold by this.
const HOLD_EASING: u32 = 2;
/// From this share of its spend to shed, a session starts no new subagents.
pub const NO_SPAWN_SHED: Fraction = Fraction::new(0.3);

/// How long a gate holds a subagent before each tool call, in whole seconds -
/// never zero, as the zod schema's `int().positive()` says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct HoldSeconds(NonZeroU32);

impl HoldSeconds {
    /// A hold known to be positive at compile time.
    const fn fixed(seconds: u32) -> Self {
        match NonZeroU32::new(seconds) {
            Some(positive) => Self(positive),
            None => Self(NonZeroU32::MIN),
        }
    }

    /// A hold of `seconds`, or `None` for zero.
    pub fn new(seconds: u32) -> Option<Self> {
        NonZeroU32::new(seconds).map(Self)
    }

    #[must_use]
    pub const fn get(self) -> u32 {
        self.0.get()
    }

    fn seconds(self) -> f64 {
        f64::from(self.get())
    }
}

/// The shortest hold worth a step, and the longest before wrapping up.
pub const MINIMUM_HOLD_SECONDS: HoldSeconds = HoldSeconds::fixed(5);
pub const MAXIMUM_HOLD_SECONDS: HoldSeconds = HoldSeconds::fixed(45);

/// One running subagent's pacing step, as the agent's hook reads it: held before
/// each tool call, or told to finish now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "step",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SubagentStep {
    Gate { hold_seconds: HoldSeconds },
    WrapUp,
}

/// The share of a subagent's unheld rate a hold saves.
#[must_use]
pub fn hold_saving(hold: HoldSeconds) -> Fraction {
    Fraction::new(hold.seconds() / (TOOL_CYCLE_SECONDS + hold.seconds()))
}

/// The hold that saves `fraction` of a subagent's rate, within the bounds.
/// A fraction that is not a number gets the shortest hold (the TypeScript
/// answers NaN there).
pub fn hold_for_saving(fraction: Fraction) -> HoldSeconds {
    let is_beyond_reach = fraction >= Fraction::WHOLE;
    let exact = if is_beyond_reach {
        MAXIMUM_HOLD_SECONDS.seconds()
    } else {
        TOOL_CYCLE_SECONDS * fraction.get() / (1.0 - fraction.get())
    };
    let rounded = exact.round().clamp(
        MINIMUM_HOLD_SECONDS.seconds(),
        MAXIMUM_HOLD_SECONDS.seconds(),
    );
    (MINIMUM_HOLD_SECONDS.get()..=MAXIMUM_HOLD_SECONDS.get())
        .find(|seconds| f64::from(*seconds).total_cmp(&rounded).is_eq())
        .and_then(HoldSeconds::new)
        .unwrap_or(MINIMUM_HOLD_SECONDS)
}

/// Whether a session sheds so much it starts no new subagents - not while its
/// shed is unknown.
#[must_use]
pub fn is_blocking_spawns(shed: Option<Fraction>) -> bool {
    shed.is_some_and(|shed| shed >= NO_SPAWN_SHED)
}

#[derive(Debug, Clone, Copy)]
pub struct StepForParams {
    pub current: Option<SubagentStep>,
    /// What the session must shed: none for one at or under the level, `None`
    /// while unknown.
    pub shed: Option<Fraction>,
}

/// The step a subagent runs under while its session sheds `shed` of its spend,
/// given the one it runs under now. A wrap-up stands. With the shed unknown, a
/// subagent not yet held gets the shortest hold.
#[must_use]
pub fn subagent_step_for(parameters: StepForParams) -> Option<SubagentStep> {
    let StepForParams { current, shed } = parameters;
    let is_wrapping_up = current == Some(SubagentStep::WrapUp);
    if is_wrapping_up {
        return current;
    }

    let Some(shed) = shed else {
        return current.or(Some(SubagentStep::Gate {
            hold_seconds: MINIMUM_HOLD_SECONDS,
        }));
    };

    let is_at_or_under_level = shed <= Fraction::NONE;
    if is_at_or_under_level {
        return None;
    }

    let is_at_longest = matches!(
        current,
        Some(SubagentStep::Gate { hold_seconds }) if hold_seconds >= MAXIMUM_HOLD_SECONDS
    );
    let is_beyond_longest_hold = is_at_longest && shed > hold_saving(MAXIMUM_HOLD_SECONDS);
    if is_beyond_longest_hold {
        return Some(SubagentStep::WrapUp);
    }

    Some(SubagentStep::Gate {
        hold_seconds: hold_for_saving(shed),
    })
}

/// Whether `next` slows a subagent more than `current` does.
#[must_use]
pub fn is_harder_step(current: Option<SubagentStep>, next: Option<SubagentStep>) -> bool {
    let hold_of = |step| match step {
        None => 0.0,
        Some(SubagentStep::Gate { hold_seconds }) => hold_seconds.seconds(),
        Some(SubagentStep::WrapUp) => f64::INFINITY,
    };
    hold_of(next) > hold_of(current)
}

/// A subagent's step once its account has room again: a hold halves, and goes
/// once it falls under the shortest (`None`); a wrap-up stays, the subagent
/// finishing.
#[must_use]
pub fn eased_subagent_step(current: SubagentStep) -> Option<SubagentStep> {
    let SubagentStep::Gate { hold_seconds } = current else {
        return Some(current);
    };

    let halved = hold_seconds.get() / HOLD_EASING;
    let is_below_minimum_hold = halved < MINIMUM_HOLD_SECONDS.get();
    if is_below_minimum_hold {
        return None;
    }

    HoldSeconds::new(halved).map(|hold| SubagentStep::Gate { hold_seconds: hold })
}

#[cfg(test)]
mod tests {
    use crate::pacing::math::subagent_steps::*;

    const SHORT_HOLD_SECONDS: u32 = 10;

    fn gate(seconds: u32) -> SubagentStep {
        SubagentStep::Gate {
            hold_seconds: HoldSeconds::new(seconds).expect("a positive hold"),
        }
    }

    fn close(actual: Fraction, expected: f64, tolerance: f64) -> bool {
        (actual.get() - expected).abs() < tolerance
    }

    fn step_for(current: Option<SubagentStep>, shed: Option<f64>) -> Option<SubagentStep> {
        subagent_step_for(StepForParams {
            current,
            shed: shed.map(Fraction::new),
        })
    }

    fn sized(shed: f64) -> SubagentStep {
        SubagentStep::Gate {
            hold_seconds: hold_for_saving(Fraction::new(shed)),
        }
    }

    #[test]
    fn the_gate_length_saves_the_share_it_was_sized_for() {
        assert!(close(
            hold_saving(hold_for_saving(Fraction::new(0.5))),
            0.5,
            0.05
        ));
        assert!(close(
            hold_saving(hold_for_saving(Fraction::new(0.6))),
            0.6,
            0.05
        ));
    }

    #[test]
    fn the_gate_length_grows_with_the_shed_and_stays_within_its_bounds() {
        assert!(hold_for_saving(Fraction::new(0.2)) < hold_for_saving(Fraction::new(0.5)));
        assert_eq!(hold_for_saving(Fraction::NONE), MINIMUM_HOLD_SECONDS);
        assert_eq!(hold_for_saving(Fraction::new(0.99)), MAXIMUM_HOLD_SECONDS);
        assert_eq!(hold_for_saving(Fraction::WHOLE), MAXIMUM_HOLD_SECONDS);
    }

    #[test]
    fn gates_sized_to_the_shed_and_the_shortest_hold_while_the_shed_is_unknown() {
        assert_eq!(step_for(None, Some(0.5)), Some(sized(0.5)));
        assert_eq!(
            step_for(None, None),
            Some(SubagentStep::Gate {
                hold_seconds: MINIMUM_HOLD_SECONDS
            })
        );
    }

    #[test]
    fn follows_the_share_up_and_down_and_lifts_the_hold_at_or_under_the_level() {
        let held = Some(gate(SHORT_HOLD_SECONDS));
        assert_eq!(step_for(held, Some(0.2)), Some(sized(0.2)));
        assert_eq!(step_for(held, Some(0.6)), Some(sized(0.6)));
        assert_eq!(step_for(held, Some(0.0)), None);
    }

    #[test]
    fn wraps_up_only_when_the_longest_hold_still_isnt_enough() {
        let longest = Some(SubagentStep::Gate {
            hold_seconds: MAXIMUM_HOLD_SECONDS,
        });
        assert_eq!(step_for(longest, Some(0.9)), Some(SubagentStep::WrapUp));
        assert_eq!(step_for(longest, Some(0.6)), Some(sized(0.6)));
        assert_eq!(
            step_for(Some(SubagentStep::WrapUp), Some(0.0)),
            Some(SubagentStep::WrapUp)
        );
    }

    #[test]
    fn easing_halves_a_hold_and_lifts_it_under_the_shortest() {
        assert_eq!(eased_subagent_step(gate(40)), Some(gate(20)));
        assert_eq!(
            eased_subagent_step(SubagentStep::Gate {
                hold_seconds: MINIMUM_HOLD_SECONDS
            }),
            None
        );
    }

    #[test]
    fn easing_lets_a_subagent_told_to_wrap_up_finish() {
        assert_eq!(
            eased_subagent_step(SubagentStep::WrapUp),
            Some(SubagentStep::WrapUp)
        );
    }

    #[test]
    fn blocks_new_subagents_only_past_the_threshold_never_on_an_unknown_shed() {
        assert!(is_blocking_spawns(Some(NO_SPAWN_SHED)));
        assert!(!is_blocking_spawns(Some(Fraction::new(
            NO_SPAWN_SHED.get() - 0.01
        ))));
        assert!(!is_blocking_spawns(None));
    }

    #[test]
    fn a_step_travels_as_the_zod_schema_shapes_it() {
        let wire = serde_json::to_value(gate(SHORT_HOLD_SECONDS)).expect("serializes");
        assert_eq!(
            wire,
            serde_json::json!({ "step": "gate", "holdSeconds": 10 })
        );
        let wrap = serde_json::to_value(SubagentStep::WrapUp).expect("serializes");
        assert_eq!(wrap, serde_json::json!({ "step": "wrapUp" }));
        assert!(serde_json::from_value::<SubagentStep>(
            serde_json::json!({ "step": "gate", "holdSeconds": 0 })
        )
        .is_err());
    }
}
