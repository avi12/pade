//! The account-wide half of one pacing pass: hand every assessment to the round,
//! take the steps it plans (effort, model, rest, stop), restore what it frees
//! and let paused sessions go, spaced.

use crate::pacing::account_round::{
    is_throttling, plan_round, OverPace, PlanRoundParams, SessionReport, WindowReport,
};
use crate::pacing::engine::{
    is_effort_step_enough, is_model_step_enough, is_stepped_down, next_step_saving, Assessment,
    EngineMemory, Pass, PauseStep, Round, RELEASE_SPACING,
};
use crate::pacing::facts::{Decision, SessionFacts, SessionId, WindowLabel};
use crate::pacing::load_shedding::{lightest_to_restore, shed_fraction};
use crate::pacing::policy::PacingStep;
use crate::pacing::units::{EpochMilliseconds, Fraction};
use crate::pacing::usage_pace::{
    is_nearly_spent, slow_rest_until, work_rhythm, BindingWindow, SlowRestParams,
};

#[derive(Clone, Copy)]
struct PauseStepParams<'a> {
    step: PacingStep,
    session: &'a SessionFacts,
    binding: &'a BindingWindow,
}

impl<'a> Pass<'a> {
    /// Hand every assessment to the account-wide round and take what it says:
    /// the sessions it steps take their next step, the ones it restores climb
    /// back, and every session's subagents are held as it plans.
    pub(super) fn round(&mut self) -> Round {
        let now = self.inputs.now;
        let leader = WindowLabel::engine();
        let report = WindowReport {
            label: leader.clone(),
            time: now,
            sessions: self
                .assessments
                .iter()
                .map(|each| Self::report_of(each, now))
                .collect(),
        };
        let outcome = plan_round(PlanRoundParams {
            reports: &[&report],
            steps: &self.inputs.memory.subagent_steps,
            stepped_at: &self.inputs.memory.stepped_at,
            leader: &leader,
            now,
        });
        for id in &outcome.plan.climb {
            self.climb(id);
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

    /// A working session as the round sees it: its own share of the account (its
    /// running subagents apart, each with its own), and - over pace - what the
    /// account must shed and what its next step would save.
    fn report_of(assessment: &Assessment<'_>, now: EpochMilliseconds) -> SessionReport {
        let live = assessment.live;
        let session = &live.facts;
        let over_pace = assessment.binding.as_ref().map(|binding| {
            let is_too_soon_to_rest = !is_nearly_spent(&binding.window)
                && is_between_rests(session.rest_ended_at, binding.keep, now);
            let pause_saving = if is_too_soon_to_rest {
                Fraction::NONE
            } else {
                Fraction::WHOLE
            };
            OverPace {
                shed: shed_fraction(binding.keep),
                saving: next_step_saving(
                    session.choice.as_ref(),
                    shed_fraction(binding.keep),
                    pause_saving,
                ),
            }
        });
        SessionReport {
            id: session.id.clone(),
            name: session.name.clone(),
            account_key: assessment.account_key.clone(),
            command: session.command.clone(),
            conversation_id: session.conversation_id.clone(),
            reported_at: live.reported_at,
            load: session.own_load,
            over_pace,
            can_step_up: assessment.can_step_up,
            has_room: assessment.has_room,
            subagents: session.subagents.clone(),
        }
    }

    pub(super) fn assessment_of(&self, id: &SessionId) -> Option<&Assessment<'a>> {
        self.assessments
            .iter()
            .find(|assessment| assessment.live.facts.id == *id)
    }

    /// Take a session's next allowed step: effort and model step down a notch
    /// at a time; resting gives way to a stop once the window has next to
    /// nothing left (`is_nearly_spent`).
    pub(super) fn climb(&mut self, id: &SessionId) {
        if let Some(decision) = self.climb_decision(id) {
            self.decisions.push(decision);
        }
    }

    pub(super) fn climb_decision(&self, id: &SessionId) -> Option<Decision> {
        let assessment = self.assessment_of(id)?;
        let binding = assessment.binding.as_ref()?;
        let session = &assessment.live.facts;
        let shed = shed_fraction(binding.keep);
        let choice = session.choice.as_ref();
        for step in PacingStep::ORDER {
            let taken = match step {
                PacingStep::Effort => choice
                    .is_some_and(|choice| is_effort_step_enough(choice, shed))
                    .then(|| Decision::StepEffortDown {
                        session: session.id.clone(),
                    }),
                PacingStep::Model => choice
                    .is_some_and(|choice| is_model_step_enough(choice, shed))
                    .then(|| Decision::StepModelDown {
                        session: session.id.clone(),
                    }),
                PacingStep::Rest | PacingStep::Stop => match self.pause_step(PauseStepParams {
                    step,
                    session,
                    binding,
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
        } = parameters;
        let now = self.inputs.now;
        let is_resting = step == PacingStep::Rest && !is_nearly_spent(&binding.window);
        let is_too_soon_to_rest =
            is_resting && is_between_rests(session.rest_ended_at, binding.keep, now);
        if is_too_soon_to_rest {
            return PauseStep::BetweenRests;
        }

        if is_resting {
            return PauseStep::Take(Decision::Rest {
                session: session.id.clone(),
                until: slow_rest_until(SlowRestParams {
                    keep: binding.keep,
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

/// Whether a session's last rest ended too recently for another: a rest right
/// after one ended would buy a "continue" only to cut off the first thing it
/// started, so it works its rhythm's stretch first. Idle time since counts, it
/// spends nothing - and a session that never rested may rest at once.
fn is_between_rests(
    rest_ended_at: Option<EpochMilliseconds>,
    keep: Fraction,
    now: EpochMilliseconds,
) -> bool {
    rest_ended_at.is_some_and(|ended| now - ended < work_rhythm(keep).stretch)
}
