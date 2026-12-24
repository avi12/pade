//! The account-wide half of one pacing pass: hand every assessment to the round,
//! take the steps it plans (effort, model, rest, stop), restore what it frees
//! and let paused sessions go, spaced.

use crate::pacing::engine::decision::{
    is_effort_step_available, is_model_step_available, is_stepped_down, Assessment, EngineMemory,
    Pass, PauseStep, Resting, Round, RELEASE_SPACING,
};
use crate::pacing::engine::facts::{Decision, SessionFacts, SessionId, WindowLabel};
use crate::pacing::engine::registry::LiveSession;
use crate::pacing::math::account_round::{
    is_throttling, plan_round, Climb, OverPace, PlanRoundParams, SessionReport, WindowReport,
};
use crate::pacing::math::load_shedding::{
    is_between_rests, lightest_to_restore, shed_fraction, BetweenRestsParams,
};
use crate::pacing::math::policy::PacingStep;
use crate::pacing::math::units::{EpochMilliseconds, Fraction};
use crate::pacing::math::usage_pace::{
    is_out_of_room, is_short_of_stretch, slow_rest_until, BindingWindow, SlowRestParams,
};

#[derive(Clone, Copy)]
struct PauseStepParams<'a> {
    step: PacingStep,
    session: &'a SessionFacts,
    binding: &'a BindingWindow,
    /// The share of its spend the round lets the session keep.
    keep: Fraction,
    is_crowded_out: bool,
}

/// What the round is told of any session: what it demands, its running
/// subagents apart. A resting one is told nothing more.
fn reported_session(
    live: &LiveSession,
    account_key: &crate::pacing::engine::facts::AccountKey,
) -> SessionReport {
    let session = &live.facts;
    SessionReport {
        id: session.id.clone(),
        name: session.name.clone(),
        account_key: account_key.clone(),
        command: session.command.clone(),
        conversation_id: session.conversation_id.clone(),
        reported_at: live.reported_at,
        load: session.own_load,
        is_resting: true,
        is_unpaced: false,
        is_exempt: false,
        over_pace: None,
        can_step_up: false,
        has_room: false,
        subagents: session.subagents.clone(),
    }
}

impl<'a> Pass<'a> {
    /// Hand every assessment to the account-wide round and take what it says:
    /// the sessions it steps take their next step, the ones it restores climb
    /// back, and every session's subagents are held as it plans.
    pub(super) fn round(&mut self) -> Round {
        let now = self.inputs.now;
        let leader = WindowLabel::engine();
        let resting = self
            .resting
            .iter()
            .map(|Resting { live, account_key }| reported_session(live, account_key));
        let exempt = self
            .exempt
            .iter()
            .map(|Resting { live, account_key }| SessionReport {
                is_resting: false,
                is_exempt: true,
                ..reported_session(live, account_key)
            });
        let report = WindowReport {
            label: leader.clone(),
            time: now,
            sessions: self
                .assessments
                .iter()
                .map(Self::report_of)
                .chain(resting)
                .chain(exempt)
                .collect(),
        };
        let outcome = plan_round(PlanRoundParams {
            reports: &[&report],
            steps: &self.inputs.memory.subagent_steps,
            stepped_at: &self.inputs.memory.stepped_at,
            leader: &leader,
            now,
        });
        for climbing in &outcome.plan.climb {
            self.climb(climbing);
        }

        for id in &outcome.plan.restore {
            self.restore(id);
        }

        for throttle in outcome
            .plan
            .throttles
            .iter()
            .filter(|each| is_throttling(each))
        {
            self.decisions.push(Decision::Throttle {
                session: throttle.session_id.clone(),
                throttle: throttle.clone(),
            });
        }

        Round {
            plan: outcome.plan,
            subagent_steps: outcome.steps,
        }
    }

    /// A working session as the round sees it: over pace, what the account must
    /// shed and what an effort or model step would save.
    fn report_of(assessment: &Assessment<'_>) -> SessionReport {
        let session = &assessment.live.facts;
        let choice = session.choice.as_ref();
        let over_pace = assessment.binding.as_ref().map(|binding| OverPace {
            shed: shed_fraction(binding.keep),
            effort_saving: choice
                .filter(|choice| choice.can_step_down.can_lower_effort)
                .map_or(Fraction::NONE, |choice| choice.effort_saving),
            model_saving: choice
                .filter(|choice| choice.can_step_down.can_lower_model)
                .map_or(Fraction::NONE, |choice| choice.model_saving),
            rest_ended_at: session.rest_ended_at,
            is_short_of_stretch: is_short_of_stretch(&binding.window, binding.rate),
        });
        SessionReport {
            is_resting: false,
            is_unpaced: assessment.is_unpaced,
            is_exempt: false,
            over_pace,
            can_step_up: assessment.can_step_up,
            has_room: assessment.has_room,
            ..reported_session(assessment.live, &assessment.account_key)
        }
    }

    pub(super) fn assessment_of(&self, id: &SessionId) -> Option<&Assessment<'a>> {
        self.assessments
            .iter()
            .find(|assessment| assessment.live.facts.id == *id)
    }

    /// Take a session's next allowed step: effort and model step down a notch
    /// at a time; resting gives way to a stop once not even the slowest rhythm
    /// fits (`is_out_of_room`).
    pub(super) fn climb(&mut self, climbing: &Climb) {
        if let Some(decision) = self.climb_decision(climbing) {
            self.decisions.push(decision);
        }
    }

    pub(super) fn climb_decision(&self, climbing: &Climb) -> Option<Decision> {
        let assessment = self.assessment_of(&climbing.session_id)?;
        let binding = assessment.binding.as_ref()?;
        let session = &assessment.live.facts;
        let keep = climbing.keep.unwrap_or(binding.keep);
        let choice = session.choice.as_ref();
        for step in PacingStep::ORDER {
            let taken =
                match step {
                    PacingStep::Effort => choice.is_some_and(is_effort_step_available).then(|| {
                        Decision::StepEffortDown {
                            session: session.id.clone(),
                        }
                    }),
                    PacingStep::Model => choice.is_some_and(is_model_step_available).then(|| {
                        Decision::StepModelDown {
                            session: session.id.clone(),
                        }
                    }),
                    PacingStep::Rest | PacingStep::Stop => match self.pause_step(PauseStepParams {
                        step,
                        session,
                        binding,
                        keep,
                        is_crowded_out: climbing.is_crowded_out,
                    }) {
                        PauseStep::BetweenRests => return None,
                        PauseStep::Take(decision) => Some(decision),
                        PauseStep::Pass => None,
                    },
                };
            if taken.is_some() {
                return taken;
            }
        }

        None
    }

    /// The rest or the stop of a climb, unless the session is between rests.
    fn pause_step(&self, parameters: PauseStepParams<'_>) -> PauseStep {
        let PauseStepParams {
            step,
            session,
            binding,
            keep,
            is_crowded_out,
        } = parameters;
        let now: EpochMilliseconds = self.inputs.now;
        let is_resting =
            step == PacingStep::Rest && !is_out_of_room(&binding.window, binding.rate, now);
        let is_too_soon_to_rest = is_resting
            && !is_crowded_out
            && is_between_rests(BetweenRestsParams {
                rest_ended_at: session.rest_ended_at,
                keep,
                now,
            });
        if is_too_soon_to_rest {
            return PauseStep::BetweenRests;
        }

        if is_resting {
            return PauseStep::Take(Decision::Rest {
                session: session.id.clone(),
                until: slow_rest_until(SlowRestParams {
                    keep,
                    ready_at: binding.ready_at,
                    now,
                }),
            });
        }

        match step {
            PacingStep::Stop => PauseStep::Take(Decision::Stop {
                session: session.id.clone(),
            }),
            PacingStep::Effort | PacingStep::Model | PacingStep::Rest => PauseStep::Pass,
        }
    }

    /// A session the round restores climbs one notch back up.
    pub(super) fn restore(&mut self, id: &SessionId) {
        let stepped = self
            .assessment_of(id)
            .map(|assessment| &assessment.live.facts)
            .filter(|session| is_stepped_down(session))
            .map(|session| session.id.clone());
        if let Some(session) = stepped {
            self.decisions.push(Decision::StepUp { session });
        }
    }

    /// The paused sessions back on pace continue one per account at a time, the
    /// lightest first, each `RELEASE_SPACING` after the last - so the account's
    /// usage shows what that one spends before the next is let go.
    pub(super) fn release_paused(&mut self, memory: &mut EngineMemory) {
        let now = self.inputs.now;
        for (account_key, candidates) in std::mem::take(&mut self.releasable) {
            let last_release = memory
                .last_release_at
                .get(&account_key)
                .copied()
                .unwrap_or(EpochMilliseconds::new(0.0));
            let is_spaced = now - last_release >= RELEASE_SPACING;
            let lightest = is_spaced
                .then(|| lightest_to_restore(&candidates))
                .flatten();
            if let Some(session) = lightest {
                memory.last_release_at.insert(account_key, now);
                self.decisions.push(Decision::Resume { session });
            }
        }
    }
}
