//! Max-min fairness for usage pacing - the port of
//! `lib/usage/pacing/engine/water-level.ts`. Every session on an account may
//! spend up to the same level L: the L at which `sum(min(load, L))` is what the
//! account may spend, `keep * sum(load)`. A session at or under L keeps all it
//! spends; one above it keeps `L / load` of it.

use crate::pacing::math::load_shedding::Load;
use crate::pacing::math::units::Fraction;

/// Shares this close to the whole are rounding, not a cut.
const WHOLE_SHARE_TOLERANCE: f64 = 1e-9;

/// The level `budget` fills the loads to - `None` when every load fits whole.
#[must_use]
pub fn water_level(loads: &[Load], budget: Load) -> Option<Load> {
    let mut ascending: Vec<f64> = loads.iter().map(|load| load.get()).collect();
    ascending.sort_by(f64::total_cmp);
    let mut remaining = budget.get().max(0.0);
    let mut waiting = u32::try_from(ascending.len()).unwrap_or(u32::MAX);
    for load in ascending {
        let share = remaining / f64::from(waiting);
        let is_over_share = load > share;
        if is_over_share {
            return Some(Load::new(share));
        }

        remaining -= load;
        waiting = waiting.saturating_sub(1);
    }

    None
}

/// What the sessions pacing slows may keep once the ones it leaves alone have
/// had theirs (`remainderKeep` in `engine/continued-charge.ts`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Remainder {
    pub keep: Fraction,
    /// The sessions left alone leave nothing.
    pub is_crowded_out: bool,
}

/// The share of their own load the other sessions keep, when the account must
/// shed `shed` of all its load: what the exempt ones spend comes off first.
#[must_use]
pub fn remainder_keep(shed: Fraction, exempt: Load, other: Load) -> Remainder {
    let has_exempt = exempt.get() > 0.0;
    if !has_exempt {
        return Remainder {
            keep: Fraction::new(1.0 - shed.get()),
            is_crowded_out: false,
        };
    }

    let spare = (1.0 - shed.get()) * (exempt.get() + other.get()) - exempt.get();
    let has_others = other.get() > 0.0;
    let keep = if has_others {
        (spare / other.get()).clamp(0.0, 1.0)
    } else {
        1.0
    };
    Remainder {
        keep: Fraction::new(keep),
        is_crowded_out: spare <= 0.0,
    }
}

/// The share of its own load each one keeps when the account may spend `keep` of
/// all of them: 1 for a load at or under the level, level / load above.
#[must_use]
pub fn keep_shares(loads: &[Load], keep: Fraction) -> Vec<Fraction> {
    let total: Load = loads.iter().copied().sum();
    let level = water_level(loads, total * keep);
    loads
        .iter()
        .map(|load| {
            let Some(level) = level.filter(|level| load > level) else {
                return Fraction::WHOLE;
            };

            let share = level.get() / load.get();
            let is_whole = share >= 1.0 - WHOLE_SHARE_TOLERANCE;
            if is_whole {
                Fraction::WHOLE
            } else {
                Fraction::new(share)
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use crate::pacing::math::water_level::*;

    const HEAVY: f64 = 60.0;
    const MIDDLE: f64 = 30.0;
    const LIGHT: f64 = 10.0;
    const BUDGET: f64 = 60.0;
    const LEVEL: f64 = 25.0;
    const KEEP: f64 = 0.6;
    const AMPLE_BUDGET: f64 = 100.0;

    fn loads() -> [Load; 3] {
        [Load::new(HEAVY), Load::new(MIDDLE), Load::new(LIGHT)]
    }

    #[test]
    fn fills_every_load_to_one_level_leaving_the_ones_under_it_whole() {
        assert_eq!(
            water_level(&loads(), Load::new(BUDGET)),
            Some(Load::new(LEVEL))
        );
        let shares = keep_shares(&loads(), Fraction::new(KEEP));
        assert_eq!(
            shares,
            vec![
                Fraction::new(LEVEL / HEAVY),
                Fraction::new(LEVEL / MIDDLE),
                Fraction::WHOLE
            ]
        );
    }

    #[test]
    fn has_no_level_while_everything_fits() {
        assert_eq!(water_level(&loads(), Load::new(AMPLE_BUDGET)), None);
        assert_eq!(water_level(&[], Load::ZERO), None);
    }
}
