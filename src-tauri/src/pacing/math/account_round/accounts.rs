//! The per-account half of a round: what each account does this round - ease the
//! holds and let the lightest stepped-down session climb back while every session
//! has room, or give every session the same level to spend up to and slow the
//! ones above it, each by its own share.

use std::collections::{HashMap, HashSet};

use crate::pacing::engine::facts::SessionId;
use crate::pacing::math::account_round::{
    subagent_key, Climb, SessionReport, SubagentKeyParts, SubagentReport, SubagentSteps,
};
use crate::pacing::math::load_shedding::{
    has_step_left, is_between_rests, lightest_to_restore, shed_fraction, BetweenRestsParams, Load,
    RestoreCandidate, StepSavings,
};
use crate::pacing::math::subagent_steps::{
    eased_subagent_step, is_blocking_spawns, is_harder_step, subagent_step_for, StepForParams,
    SubagentStep,
};
use crate::pacing::math::units::{EpochMilliseconds, Fraction};
use crate::pacing::math::water_level::{keep_shares, remainder_keep, Remainder};

/// What the round decided for one account.
#[derive(Default)]
pub(super) struct AccountPlan {
    pub(super) climb: Vec<Climb>,
    pub(super) restore: Vec<SessionId>,
    pub(super) steps: SubagentSteps,
    /// The sessions that may start no subagent.
    pub(super) blocked: HashSet<SessionId>,
    pub(super) has_stepped: bool,
}

#[derive(Clone, Copy)]
pub(super) struct AccountInputs<'a> {
    pub(super) sessions: &'a [&'a SessionReport],
    pub(super) steps: &'a SubagentSteps,
    /// When a round last stepped each session.
    pub(super) stepped_at: &'a HashMap<SessionId, EpochMilliseconds>,
    pub(super) now: EpochMilliseconds,
}

/// A session's running subagents, each under its round key.
fn subagents_of(session: &SessionReport) -> impl Iterator<Item = (String, &SubagentReport)> {
    session.subagents.iter().map(|subagent| {
        let key = subagent_key(SubagentKeyParts {
            session_id: session.id.as_str(),
            subagent_id: subagent.id.as_str(),
        });
        (key, subagent)
    })
}

/// A session's load: its own demand and its subagents'.
fn total_load(session: &SessionReport) -> Load {
    session.load
        + session
            .subagents
            .iter()
            .map(|subagent| subagent.load)
            .sum::<Load>()
}

/// The steps `step_of` leaves each of a session's running subagents.
fn steps_of(
    session: &SessionReport,
    steps: &SubagentSteps,
    step_of: impl Fn(Option<SubagentStep>) -> Option<SubagentStep>,
) -> SubagentSteps {
    subagents_of(session)
        .filter_map(|(key, _)| step_of(steps.get(&key).copied()).map(|step| (key, step)))
        .collect()
}

/// What the account must shed: the most any of its over-pace sessions asks for -
/// `None` while none of them has a measured burn.
fn account_shed(sessions: &[&SessionReport]) -> Option<Fraction> {
    let mut shed: Option<Fraction> = None;
    for session in sessions {
        let session_shed = session.over_pace.and_then(|over_pace| over_pace.shed);
        let is_larger_shed = session_shed.is_some_and(|asked| shed.is_none_or(|held| asked > held));
        if is_larger_shed {
            shed = session_shed;
        }
    }

    shed
}

/// An account on pace: once every session working on it has room, each hold eases
/// and the lightest stepped-down session climbs back.
fn ease_account(inputs: AccountInputs<'_>) -> AccountPlan {
    let AccountInputs {
        sessions, steps, ..
    } = inputs;
    let has_room = sessions
        .iter()
        .all(|session| session.has_room || session.is_resting);
    let next_steps = sessions
        .iter()
        .filter(|session| !session.is_unpaced)
        .flat_map(|session| {
            steps_of(session, steps, |held| match held {
                Some(current) if has_room => eased_subagent_step(current),
                Some(_) | None => held,
            })
        })
        .collect();
    let restorable: Vec<RestoreCandidate<SessionId>> = sessions
        .iter()
        .filter(|session| session.can_step_up)
        .map(|session| RestoreCandidate {
            id: session.id.clone(),
            load: total_load(session),
        })
        .collect();
    let restoring = lightest_to_restore(&restorable);
    AccountPlan {
        has_stepped: restoring.is_some(),
        restore: restoring.into_iter().collect(),
        steps: next_steps,
        ..AccountPlan::default()
    }
}

/// Whether the session was stepped after its window measured it.
fn is_stale_after_step(session: &SessionReport, inputs: AccountInputs<'_>) -> bool {
    inputs
        .stepped_at
        .get(&session.id)
        .is_some_and(|stepped| *stepped > session.reported_at)
}

/// One session's part of an over-pace round.
struct PacedSession {
    is_climbing: bool,
    /// Climbing to a rest rather than to an effort or model step.
    is_rest_due: bool,
    steps: SubagentSteps,
    is_blocking_spawns: bool,
}

/// By the share it keeps: whether a session climbs, the steps its subagents run
/// under, and whether it may spawn.
fn pace_session(
    session: &SessionReport,
    remainder: Remainder,
    inputs: AccountInputs<'_>,
) -> PacedSession {
    let Remainder {
        keep,
        is_crowded_out,
    } = remainder;
    let shed = shed_fraction(keep);
    // An effort or model step while it still has one, else it rests. A session
    // its window didn't judge over pace takes neither, and is reached through
    // its subagents.
    let resting_over_pace = session.over_pace.filter(|over_pace| {
        !has_step_left(StepSavings {
            effort_saving: over_pace.effort_saving,
            model_saving: over_pace.model_saving,
        })
    });
    let is_waiting_to_rest = resting_over_pace.is_some_and(|over_pace| {
        !is_crowded_out
            && !over_pace.is_short_of_stretch
            && is_between_rests(BetweenRestsParams {
                rest_ended_at: over_pace.rest_ended_at,
                keep,
                now: inputs.now,
            })
    });
    // A rest holds the subagents itself: holding them besides would slow them
    // twice over.
    let held_shed = if resting_over_pace.is_some() {
        Fraction::NONE
    } else {
        shed.unwrap_or(Fraction::NONE)
    };
    let is_climbing = shed.is_some()
        && session.over_pace.is_some()
        && !is_stale_after_step(session, inputs)
        && !is_waiting_to_rest;
    PacedSession {
        is_climbing,
        is_rest_due: is_climbing && resting_over_pace.is_some(),
        steps: steps_of(session, inputs.steps, |current| {
            subagent_step_for(StepForParams {
                current,
                shed: Some(held_shed),
            })
        }),
        is_blocking_spawns: is_blocking_spawns(shed),
    }
}

struct KeptRunningParams<'a, 'b> {
    judged: &'b [(&'a SessionReport, Fraction, PacedSession)],
    has_exempt: bool,
    budget: f64,
}

/// The sessions to leave running when they would otherwise rest: what the
/// account may spend, less what the sessions still working spend at their keep
/// share, buys rest-due sessions lightest first, each at its whole load, while
/// one more still fits. Nothing is kept when a session pacing leaves alone runs
/// anyway, or when even the lightest costs more than what is left.
fn sessions_kept_running(parameters: KeptRunningParams<'_, '_>) -> HashSet<SessionId> {
    let KeptRunningParams {
        judged,
        has_exempt,
        budget,
    } = parameters;
    let mut kept = HashSet::new();
    if has_exempt {
        return kept;
    }

    let mut remaining = budget;
    for (session, keep, paced) in judged {
        if !paced.is_rest_due {
            remaining -= total_load(session).get() * keep.get();
        }
    }

    let mut due_lightest_first: Vec<(&SessionReport, Load)> = judged
        .iter()
        .filter(|(_, _, paced)| paced.is_rest_due)
        .map(|(session, _, _)| (*session, total_load(session)))
        .collect();
    due_lightest_first.sort_by(|(_, first), (_, second)| first.get().total_cmp(&second.get()));
    for (session, load) in due_lightest_first {
        let is_over_budget = load.get() > remaining;
        if is_over_budget {
            break;
        }

        kept.insert(session.id.clone());
        remaining -= load.get();
    }

    kept
}

/// An account over pace: every session may spend up to the same level, and each
/// one above it is slowed by its own share.
fn level_account(inputs: AccountInputs<'_>, shed: Fraction) -> AccountPlan {
    let (exempt, judged): (Vec<&SessionReport>, Vec<&SessionReport>) = inputs
        .sessions
        .iter()
        .copied()
        .partition(|session| session.is_exempt);
    let loads: Vec<Load> = judged.iter().map(|session| total_load(session)).collect();
    let share = remainder_keep(
        shed,
        exempt.iter().map(|session| total_load(session)).sum(),
        loads.iter().copied().sum(),
    );
    let keeps = keep_shares(&loads, share.keep);
    let mut plan = AccountPlan::default();
    let mut paced_sessions = Vec::new();
    for (&session, keep) in judged.iter().zip(keeps) {
        if session.is_resting {
            continue;
        }

        let paced = pace_session(session, Remainder { keep, ..share }, inputs);
        paced_sessions.push((session, keep, paced));
    }

    let kept_running = sessions_kept_running(KeptRunningParams {
        judged: &paced_sessions,
        has_exempt: !exempt.is_empty(),
        budget: share.keep.get() * loads.iter().copied().sum::<Load>().get(),
    });
    for (session, keep, paced) in paced_sessions {
        plan.steps.extend(paced.steps);
        let is_kept = kept_running.contains(&session.id);
        let is_climbing_unkept = paced.is_climbing && !is_kept;
        if is_climbing_unkept {
            plan.climb.push(Climb {
                session_id: session.id.clone(),
                keep: Some(keep),
                is_crowded_out: share.is_crowded_out,
            });
        }

        let is_blocking_unkept = paced.is_blocking_spawns && !is_kept;
        if is_blocking_unkept {
            plan.blocked.insert(session.id.clone());
        }
    }

    let has_harder_hold = plan
        .steps
        .iter()
        .any(|(key, next)| is_harder_step(inputs.steps.get(key).copied(), Some(*next)));
    plan.has_stepped = !plan.climb.is_empty() || has_harder_hold;
    plan
}

/// The session with the largest load a round can still step.
fn largest_steppable(inputs: AccountInputs<'_>) -> Option<&SessionReport> {
    let mut largest: Option<&SessionReport> = None;
    for session in inputs.sessions {
        let is_steppable = session.over_pace.is_some() && !is_stale_after_step(session, inputs);
        let is_larger = largest.is_none_or(|held| total_load(session) > total_load(held));
        let is_new_largest = is_steppable && is_larger;
        if is_new_largest {
            largest = Some(session);
        }
    }

    largest
}

/// The largest subagent of a session that holds no step yet.
fn largest_unheld(session: &SessionReport, steps: &SubagentSteps) -> Option<String> {
    let mut largest: Option<(String, Load)> = None;
    for (key, subagent) in subagents_of(session) {
        let is_larger = largest
            .as_ref()
            .is_none_or(|(_, load)| subagent.load > *load);
        let is_new_largest = !steps.contains_key(&key) && is_larger;
        if is_new_largest {
            largest = Some((key, subagent.load));
        }
    }

    largest.map(|(key, _)| key)
}

/// The shed is unknown: the gentlest move that still acts, on the largest load
/// only - its own step if it has one, else the shortest hold on its largest
/// unheld subagent, else its next step.
fn nudge_largest(inputs: AccountInputs<'_>) -> AccountPlan {
    let mut plan = AccountPlan {
        steps: inputs
            .sessions
            .iter()
            .flat_map(|session| steps_of(session, inputs.steps, |current| current))
            .collect(),
        ..AccountPlan::default()
    };
    let Some(largest) = largest_steppable(inputs) else {
        return plan;
    };
    let Some(over_pace) = largest.over_pace else {
        return plan;
    };

    plan.has_stepped = true;
    let has_own_step = has_step_left(StepSavings {
        effort_saving: over_pace.effort_saving,
        model_saving: over_pace.model_saving,
    });
    let unheld = largest_unheld(largest, inputs.steps).filter(|_| !has_own_step);
    let hold = subagent_step_for(StepForParams {
        current: None,
        shed: None,
    });
    if let Some((key, hold)) = unheld.zip(hold) {
        plan.steps.insert(key, hold);
        return plan;
    }

    plan.climb.push(Climb {
        session_id: largest.id.clone(),
        keep: None,
        is_crowded_out: false,
    });
    plan
}

/// One account's sessions and the round's say over them.
pub(super) fn plan_account(inputs: AccountInputs<'_>) -> AccountPlan {
    // Easing and nudging never concern a session pacing leaves alone.
    let judged: Vec<&SessionReport> = inputs
        .sessions
        .iter()
        .copied()
        .filter(|session| !session.is_exempt)
        .collect();
    let without_exempt = AccountInputs {
        sessions: &judged,
        ..inputs
    };
    let is_over_pace = judged.iter().any(|session| session.over_pace.is_some());
    if !is_over_pace {
        return ease_account(without_exempt);
    }

    match account_shed(&judged) {
        Some(shed) => level_account(inputs, shed),
        None => nudge_largest(without_exempt),
    }
}
