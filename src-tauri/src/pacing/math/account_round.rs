//! One account-wide pacing round over every live session in every PADE window,
//! and every subagent those sessions run - the port of
//! `lib/usage/pacing/engine/account-round.ts`. The wire types match the zod schemas
//! there (camelCase), so a report or plan crosses IPC unchanged.
//!
//! An account's burn is one number for all of it, so its slowdown is one
//! decision. Each window owns its own sessions - only it can switch a session's
//! model or stop it - so each window reports what its sessions demand and what
//! their steps would save, and ONE window, the leader (the open window whose
//! label sorts first among those reporting), plans the round for all of them:
//!
//! * over pace, every session may spend up to the same level (`water_level`), its
//!   load being its own demand plus its subagents'. A session at or under the
//!   level is left alone; one above it sheds its own share: an effort or model
//!   step that covers it, else rests;
//! * the subagents of a session stepping its choice are held to the same share; a
//!   resting session's are not held besides, the rest holds them;
//! * a session shedding `NO_SPAWN_SHED` or more may not start a subagent;
//! * a resting session counts toward the level, and nothing more is asked of it;
//! * with room again on every session of the account, the lightest stepped-down
//!   session climbs back and each subagent's hold eases;
//! * a session nothing paces has its subagents' steps lifted at once.
//!
//! A session stepped by a round is skipped until its window reports again, so a
//! report older than the step never steps it twice.

mod accounts;

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::pacing::engine::facts::{
    AccountKey, ConversationId, SessionId, SubagentId, WindowLabel,
};
use crate::pacing::math::load_shedding::Load;
use crate::pacing::math::subagent_steps::SubagentStep;
use crate::pacing::math::units::{EpochMilliseconds, Fraction, SpanMilliseconds};
use crate::util::validated::PathText;
use accounts::{plan_account, AccountInputs, AccountPlan};

/// The channel the windows share the round on (they share an origin).
pub const PACING_CHANNEL: &str = "pade.usage-pacing";

/// A window's report counts for this many of its scans.
const REPORT_LIFETIME_POLLS: f64 = 2.5;

/// One running subagent a session reports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentReport {
    /// The agent's own subagent id, as its hooks report its tool calls.
    pub id: SubagentId,
    pub description: Option<String>,
    /// What it spends while unthrottled, on the sessions' scale.
    pub load: Load,
}

/// What a window found of a session over pace.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverPace {
    /// What the account must shed - `None` while unmeasured.
    pub shed: Option<Fraction>,
    /// What an effort step would save of its own load, 0 when it has none.
    pub effort_saving: Fraction,
    /// What a model step would save of its own load, 0 when it has none.
    pub model_saving: Fraction,
    pub rest_ended_at: Option<EpochMilliseconds>,
    /// What is left of the window can't hold one stretch of work.
    pub is_short_of_stretch: bool,
}

/// A session the round slows, and the share of its spend it keeps (`None` while
/// unknown).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Climb {
    pub session_id: SessionId,
    pub keep: Option<Fraction>,
    /// The exempt sessions leave nothing: rest now, owing no work stretch.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_crowded_out: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionReport {
    pub id: SessionId,
    /// The tab's name, for the usage panel's list.
    pub name: String,
    pub account_key: AccountKey,
    pub(crate) command: PathText,
    pub conversation_id: Option<ConversationId>,
    /// When its window measured it.
    pub reported_at: EpochMilliseconds,
    /// What it spends while unthrottled, its running subagents excluded.
    pub load: Load,
    /// Resting now: it counts toward the level, and nothing more is asked.
    pub is_resting: bool,
    /// Nothing paces it: its week is about to reset or has just done so.
    pub is_unpaced: bool,
    /// Left alone by pacing: its spend comes off before the others share.
    #[serde(default)]
    pub is_exempt: bool,
    pub over_pace: Option<OverPace>,
    /// Stepped down, with room to step back up.
    pub can_step_up: bool,
    /// On pace with room to spare.
    pub has_room: bool,
    pub subagents: Vec<SubagentReport>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowReport {
    pub label: WindowLabel,
    #[serde(rename = "at")]
    pub time: EpochMilliseconds,
    pub sessions: Vec<SessionReport>,
}

/// The round's subagent steps by `subagent_key` - its memory, kept where every
/// window reads it, so a new leader takes over where the last one stopped.
pub type SubagentSteps = BTreeMap<String, SubagentStep>;

/// One subagent's throttle, as the usage panel names it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThrottledSubagent {
    pub id: SubagentId,
    pub description: Option<String>,
    pub step: SubagentStep,
}

/// One session's throttle as the round set it, with what the usage panel names
/// it by.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThrottledSession {
    pub session_id: SessionId,
    /// The window that holds the session, for bringing it forward.
    pub window_label: WindowLabel,
    pub name: String,
    pub is_blocking_spawns: bool,
    pub subagents: Vec<ThrottledSubagent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundPlan {
    pub leader: WindowLabel,
    #[serde(rename = "at")]
    pub time: EpochMilliseconds,
    /// Sessions to take their next step, each in its own window.
    pub climb: Vec<Climb>,
    /// Stepped-down sessions to step back up.
    pub restore: Vec<SessionId>,
    /// Accounts a step went to: every window starts their burn rate over.
    pub stepped_accounts: Vec<AccountKey>,
    /// Every reported session, throttled or not - an empty throttle lifts it.
    pub throttles: Vec<ThrottledSession>,
}

/// What one window says to the others on the channel. The `kind` tag is the
/// TypeScript's `PacingMessageKind`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PacingMessage {
    Report { report: WindowReport },
    Plan { plan: RoundPlan },
    Gone { label: WindowLabel },
}

/// A window's report counts this long - a couple of its scans - so a window that
/// closed without a goodbye stops leading and stops being planned for.
#[must_use]
pub fn report_lifetime(poll: SpanMilliseconds) -> SpanMilliseconds {
    poll * REPORT_LIFETIME_POLLS
}

#[derive(Debug, Clone, Copy)]
pub struct FreshReportsParams<'a> {
    pub reports: &'a [WindowReport],
    pub now: EpochMilliseconds,
    pub lifetime: SpanMilliseconds,
}

/// The reports still current at `now`.
#[must_use]
pub fn fresh_reports(parameters: FreshReportsParams<'_>) -> Vec<&WindowReport> {
    let FreshReportsParams {
        reports,
        now,
        lifetime,
    } = parameters;
    reports
        .iter()
        .filter(|report| now - report.time <= lifetime)
        .collect()
}

/// The window that plans the round: the first label among the reporting ones, in
/// the UTF-16 order JavaScript sorts strings by.
pub fn round_leader(reports: &[&WindowReport]) -> Option<WindowLabel> {
    reports
        .iter()
        .map(|report| &report.label)
        .min_by(|first, second| {
            first
                .as_str()
                .encode_utf16()
                .cmp(second.as_str().encode_utf16())
        })
        .cloned()
}

#[derive(Debug, Clone, Copy)]
pub struct SubagentKeyParts<'a> {
    pub session_id: &'a str,
    pub subagent_id: &'a str,
}

/// How the round keys one subagent: its session and its own id.
#[must_use]
pub fn subagent_key(parts: SubagentKeyParts<'_>) -> String {
    format!("{}/{}", parts.session_id, parts.subagent_id)
}

#[derive(Debug, Clone, Copy)]
pub struct PlanRoundParams<'a> {
    pub reports: &'a [&'a WindowReport],
    /// The round's subagent steps so far, by `subagent_key`.
    pub steps: &'a SubagentSteps,
    /// When a round last stepped each session.
    pub stepped_at: &'a HashMap<SessionId, EpochMilliseconds>,
    pub leader: &'a WindowLabel,
    pub now: EpochMilliseconds,
}

/// The round and the subagent steps it leaves.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RoundOutcome {
    pub plan: RoundPlan,
    pub steps: SubagentSteps,
}

/// Every session reported, grouped by account in the order each account first
/// appears.
fn sessions_by_account<'a>(
    reports: &[&'a WindowReport],
) -> Vec<(&'a AccountKey, Vec<&'a SessionReport>)> {
    let mut by_account: Vec<(&AccountKey, Vec<&SessionReport>)> = Vec::new();
    for session in reports.iter().flat_map(|report| &report.sessions) {
        let key = &session.account_key;
        match by_account.iter_mut().find(|(account, _)| *account == key) {
            Some((_, sessions)) => sessions.push(session),
            None => by_account.push((key, vec![session])),
        }
    }

    by_account
}

/// The window that last reported a session.
fn window_label_of(reports: &[&WindowReport], session_id: &SessionId) -> Option<WindowLabel> {
    reports
        .iter()
        .rev()
        .find(|report| {
            report
                .sessions
                .iter()
                .any(|session| session.id == *session_id)
        })
        .map(|report| report.label.clone())
}

#[derive(Clone, Copy)]
struct ThrottleParams<'a> {
    session: &'a SessionReport,
    account: &'a AccountPlan,
    reports: &'a [&'a WindowReport],
}

/// `None` only for a session no report holds, which a round never asks about.
fn throttle_of(parameters: ThrottleParams<'_>) -> Option<ThrottledSession> {
    let ThrottleParams {
        session,
        account,
        reports,
    } = parameters;
    Some(ThrottledSession {
        session_id: session.id.clone(),
        window_label: window_label_of(reports, &session.id)?,
        name: session.name.clone(),
        is_blocking_spawns: account.blocked.contains(&session.id),
        subagents: session
            .subagents
            .iter()
            .filter_map(|subagent| {
                let key = subagent_key(SubagentKeyParts {
                    session_id: session.id.as_str(),
                    subagent_id: subagent.id.as_str(),
                });
                account.steps.get(&key).map(|step| ThrottledSubagent {
                    id: subagent.id.clone(),
                    description: subagent.description.clone(),
                    step: *step,
                })
            })
            .collect(),
    })
}

/// The round over every fresh window's sessions, account by account, and the
/// subagent steps it leaves - a subagent no longer reported loses its step.
#[must_use]
pub fn plan_round(parameters: PlanRoundParams<'_>) -> RoundOutcome {
    let PlanRoundParams {
        reports,
        steps,
        stepped_at,
        leader,
        now,
    } = parameters;
    let mut plan = RoundPlan {
        leader: leader.clone(),
        time: now,
        climb: Vec::new(),
        restore: Vec::new(),
        stepped_accounts: Vec::new(),
        throttles: Vec::new(),
    };
    let mut next_steps = SubagentSteps::new();
    for (account_key, sessions) in sessions_by_account(reports) {
        let account = plan_account(AccountInputs {
            sessions: &sessions,
            steps,
            stepped_at,
            now,
        });
        plan.climb.extend(account.climb.iter().cloned());
        plan.restore.extend(account.restore.iter().cloned());
        next_steps.extend(account.steps.iter().map(|(key, step)| (key.clone(), *step)));
        if account.has_stepped {
            plan.stepped_accounts.push(account_key.clone());
        }

        plan.throttles.extend(sessions.iter().filter_map(|session| {
            throttle_of(ThrottleParams {
                session,
                account: &account,
                reports,
            })
        }));
    }

    RoundOutcome {
        plan,
        steps: next_steps,
    }
}

/// A throttle as the session's control file holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlThrottle {
    pub is_blocking_spawns: bool,
    pub subagents: BTreeMap<SubagentId, SubagentStep>,
}

/// Whether a throttle asks anything of its session.
#[must_use]
pub fn is_throttling(throttle: &ThrottledSession) -> bool {
    throttle.is_blocking_spawns || !throttle.subagents.is_empty()
}

/// A throttle as the session's control file holds it.
#[must_use]
pub fn control_throttle(throttle: &ThrottledSession) -> ControlThrottle {
    ControlThrottle {
        is_blocking_spawns: throttle.is_blocking_spawns,
        subagents: throttle
            .subagents
            .iter()
            .map(|subagent| (subagent.id.clone(), subagent.step))
            .collect(),
    }
}

#[cfg(test)]
mod tests;
