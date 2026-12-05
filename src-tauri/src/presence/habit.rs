//! What a source of the weekly habit says of a moment, and the one rule that
//! combines the sources.
//!
//! Sources watch the same weeks, so their weeks are never added up: the time
//! away is their shares weighed by how much each saw, believed as far as the
//! one that saw the most.

use std::time::Duration;

use crate::presence::forecast::AbsenceSource;

/// The share assumed of a time nothing is known about.
pub(crate) const PRIOR_PRESENT_SHARE: f64 = 0.33;
/// How many observed weeks an assumption weighs as much as.
pub(crate) const PRIOR_WEIGHT: f64 = 1.0;

/// How much of one time of the week was seen, in weeks of that time.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct Evidence {
    pub(crate) observed: f64,
    pub(crate) away: f64,
}

/// How likely the user is away: the part observation shows, which grows with
/// how much was observed and can be planned on, and the part still assumed,
/// which can't.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct AwayShare {
    pub(crate) learned: f64,
    pub(crate) assumed: f64,
}

impl Evidence {
    /// What was seen blended with the assumption by how much was seen.
    pub(crate) fn away_share(self) -> AwayShare {
        let weight = self.observed + PRIOR_WEIGHT;
        AwayShare {
            learned: self.away / weight,
            assumed: (1.0 - PRIOR_PRESENT_SHARE) * PRIOR_WEIGHT / weight,
        }
    }
}

/// One source of the weekly habit.
pub(crate) trait Habit {
    fn source(&self) -> AbsenceSource;

    /// What it saw of the time of the week holding `time`.
    fn evidence(&self, time: Duration) -> Evidence;
}

/// The sources' evidence of `time` as one, named after the last of them that saw
/// anything of it.
pub(crate) fn combined(habits: &[&dyn Habit], time: Duration) -> (Evidence, AbsenceSource) {
    let mut source = AbsenceSource::Habit;
    let mut most: f64 = 0.0;
    let mut observed = 0.0;
    let mut away = 0.0;
    for habit in habits {
        let evidence = habit.evidence(time);
        let has_seen = evidence.observed > 0.0;
        if !has_seen {
            continue;
        }

        source = habit.source();
        most = most.max(evidence.observed);
        observed += evidence.observed;
        away += evidence.away;
    }
    let has_seen_nothing = most <= 0.0;
    if has_seen_nothing {
        return (Evidence::default(), source);
    }

    let evidence = Evidence {
        observed: most,
        away: away / observed * most,
    };
    (evidence, source)
}

#[cfg(test)]
mod tests;
