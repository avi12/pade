use crate::pacing::engine::facts::{
    AccountKey, ConversationId, SessionId, SubagentId, WindowLabel,
};
use crate::pacing::math::account_round::*;
use crate::pacing::math::subagent_steps::{hold_for_saving, HoldSeconds, MAXIMUM_HOLD_SECONDS};
use crate::util::validated::PathText;

const STANDARD_LOAD: f64 = 10.0;
const MINUTES_AGO: f64 = 10.0;
const SHORT_LIFETIME_MS: f64 = 150_000.0;
const SHED: f64 = 0.4;
const HALF_SHED: f64 = 0.5;
const MODEL_SAVING: f64 = 0.7;
const HEAVY_LOAD: f64 = 30.0;
const SUBAGENT_LOAD: f64 = 10.0;
const REPORT_AGE_MS: f64 = 30_000.0;
const STEP_AGE_MS: f64 = 10_000.0;
const LONG_HOLD_SECONDS: u32 = 20;
/// The level of loads 60, 30 and 10 when 60 may be spent.
const LEVEL: f64 = 25.0;
const HEAVY_TOTAL: f64 = 60.0;
const SEVERAL_SUBAGENTS: u32 = 3;

const NOW: EpochMilliseconds = EpochMilliseconds::new(1_794_052_800_000.0);
const ACCOUNT: &str = "avi@example.com";

fn session(id: &str) -> SessionReport {
    SessionReport {
        id: SessionId::new(id),
        name: id.to_string(),
        account_key: AccountKey::new(ACCOUNT),
        command: PathText::try_from("claude".to_string()).expect("a command"),
        conversation_id: Some(ConversationId::new(format!("{id}-conversation"))),
        reported_at: NOW,
        load: Load::new(STANDARD_LOAD),
        is_resting: false,
        is_unpaced: false,
        is_exempt: false,
        over_pace: None,
        can_step_up: false,
        has_room: false,
        subagents: Vec::new(),
    }
}

fn over(shed: f64, model_saving: f64) -> OverPace {
    OverPace {
        shed: Some(Fraction::new(shed)),
        effort_saving: Fraction::NONE,
        model_saving: Fraction::new(model_saving),
        rest_ended_at: None,
        is_short_of_stretch: false,
    }
}

fn over_pace(id: &str, load: f64, shed: f64) -> SessionReport {
    SessionReport {
        load: Load::new(load),
        over_pace: Some(over(shed, 0.0)),
        ..session(id)
    }
}

fn subagent(id: &str, load: f64) -> SubagentReport {
    SubagentReport {
        id: SubagentId::new(id),
        description: None,
        load: Load::new(load),
    }
}

fn window_report(label: &str, sessions: Vec<SessionReport>) -> WindowReport {
    WindowReport {
        label: WindowLabel::new(label),
        time: NOW,
        sessions,
    }
}

fn key(session_id: &str, subagent_id: &str) -> String {
    subagent_key(SubagentKeyParts {
        session_id,
        subagent_id,
    })
}

fn gate(seconds: u32) -> SubagentStep {
    SubagentStep::Gate {
        hold_seconds: HoldSeconds::new(seconds).expect("a positive hold"),
    }
}

fn round_with(
    reports: &[WindowReport],
    steps: &SubagentSteps,
    stepped_at: &HashMap<SessionId, EpochMilliseconds>,
) -> RoundOutcome {
    let references: Vec<&WindowReport> = reports.iter().collect();
    plan_round(PlanRoundParams {
        reports: &references,
        steps,
        stepped_at,
        leader: &WindowLabel::new("main"),
        now: NOW,
    })
}

fn round(sessions: Vec<SessionReport>) -> RoundOutcome {
    round_with(
        &[window_report("main", sessions)],
        &SubagentSteps::new(),
        &HashMap::new(),
    )
}

fn climbed(outcome: &RoundOutcome) -> Vec<&str> {
    outcome
        .plan
        .climb
        .iter()
        .map(|climb| climb.session_id.as_str())
        .collect()
}

/// Loads 60 (its three subagents included), 30 and 10; the account keeps 60%.
fn uneven() -> Vec<SessionReport> {
    let heavy = SessionReport {
        over_pace: Some(over(SHED, MODEL_SAVING)),
        subagents: ["a1", "a2", "a3"]
            .map(|id| subagent(id, SUBAGENT_LOAD))
            .to_vec(),
        ..over_pace("heavy", HEAVY_LOAD, SHED)
    };
    vec![
        heavy,
        over_pace("middle", HEAVY_LOAD, SHED),
        over_pace("light", STANDARD_LOAD, SHED),
    ]
}

#[test]
fn the_leader_is_one_window_the_same_whichever_window_asks() {
    let reports = [
        window_report("window-2", vec![]),
        window_report("main", vec![]),
        window_report("window-1", vec![]),
    ];
    let forward: Vec<&WindowReport> = reports.iter().collect();
    let reversed: Vec<&WindowReport> = reports.iter().rev().collect();
    assert_eq!(
        round_leader(&forward).as_ref().map(WindowLabel::as_str),
        Some("main")
    );
    assert_eq!(
        round_leader(&reversed).as_ref().map(WindowLabel::as_str),
        Some("main")
    );
    assert_eq!(round_leader(&[]), None);
}

#[test]
fn a_window_that_stopped_reporting_is_dropped_so_the_next_one_leads() {
    let stale = WindowReport {
        time: NOW - SpanMilliseconds::from_minutes(MINUTES_AGO),
        ..window_report("main", vec![])
    };
    let reports = [stale, window_report("window-1", vec![])];
    let fresh = fresh_reports(FreshReportsParams {
        reports: &reports,
        now: NOW,
        lifetime: SpanMilliseconds::new(SHORT_LIFETIME_MS),
    });
    assert_eq!(
        round_leader(&fresh).as_ref().map(WindowLabel::as_str),
        Some("window-1")
    );
}

#[test]
fn a_report_lives_two_and_a_half_scans() {
    assert_eq!(
        report_lifetime(SpanMilliseconds::new(60_000.0)),
        SpanMilliseconds::new(150_000.0)
    );
}

#[test]
fn slows_each_session_over_the_level_by_its_own_share() {
    let outcome = round(uneven());
    assert_eq!(climbed(&outcome), ["heavy", "middle"]);
    let keeps: Vec<Option<Fraction>> = outcome.plan.climb.iter().map(|climb| climb.keep).collect();
    assert_eq!(
        keeps,
        [
            Some(Fraction::new(LEVEL / HEAVY_TOTAL)),
            Some(Fraction::new(LEVEL / HEAVY_LOAD))
        ]
    );
    assert_eq!(outcome.plan.stepped_accounts, [ACCOUNT]);
}

#[test]
fn holds_and_blocks_only_by_the_sessions_own_shed() {
    let outcome = round(uneven());
    let held = SubagentStep::Gate {
        hold_seconds: hold_for_saving(Fraction::new(1.0 - LEVEL / HEAVY_TOTAL)),
    };
    assert_eq!(outcome.steps.len(), 3);
    assert!(outcome.steps.values().all(|step| *step == held));
    let blocked: Vec<&str> = outcome
        .plan
        .throttles
        .iter()
        .filter(|throttle| throttle.is_blocking_spawns)
        .map(|throttle| throttle.session_id.as_str())
        .collect();
    assert_eq!(blocked, ["heavy"]);
}

#[test]
fn counts_a_resting_sessions_demand_and_asks_nothing_more_of_it() {
    let resting = SessionReport {
        is_resting: true,
        load: Load::new(HEAVY_TOTAL),
        ..session("resting")
    };
    let outcome = round(vec![
        resting,
        over_pace("working", SUBAGENT_LOAD, HALF_SHED),
    ]);
    assert_eq!(climbed(&outcome), Vec::<&str>::new());
}

#[test]
fn nudges_only_the_largest_load_while_the_shed_is_unknown() {
    let unknown = |id: &str, load| SessionReport {
        over_pace: Some(OverPace {
            shed: None,
            ..over(0.0, 0.0)
        }),
        load: Load::new(load),
        ..session(id)
    };
    let outcome = round(vec![unknown("small", 10.0), unknown("large", 40.0)]);
    assert_eq!(climbed(&outcome), ["large"]);
    assert_eq!(
        outcome.plan.climb.first().and_then(|climb| climb.keep),
        None
    );
}

#[test]
fn does_not_step_a_session_again_on_a_report_older_than_its_last_step() {
    let stale = SessionReport {
        reported_at: NOW - SpanMilliseconds::new(REPORT_AGE_MS),
        ..over_pace("s", STANDARD_LOAD, HALF_SHED)
    };
    let stepped_at = HashMap::from([(
        SessionId::new("s"),
        NOW - SpanMilliseconds::new(STEP_AGE_MS),
    )]);
    let outcome = round_with(
        &[window_report("main", vec![stale])],
        &SubagentSteps::new(),
        &stepped_at,
    );
    assert_eq!(climbed(&outcome), Vec::<&str>::new());
}

#[test]
fn steps_gates_and_blocks_nothing_on_three_sessions_nothing_paces() {
    for subagent_count in [0, SEVERAL_SUBAGENTS] {
        let sessions: Vec<SessionReport> = ["a", "b", "c"]
            .into_iter()
            .map(|id| SessionReport {
                is_unpaced: true,
                subagents: (0..subagent_count)
                    .map(|i| subagent(&format!("agent-{i}"), SUBAGENT_LOAD))
                    .collect(),
                ..session(id)
            })
            .collect();
        let steps = SubagentSteps::from([
            (
                key("a", "agent-0"),
                SubagentStep::Gate {
                    hold_seconds: MAXIMUM_HOLD_SECONDS,
                },
            ),
            (key("b", "agent-1"), SubagentStep::WrapUp),
        ]);
        let outcome = round_with(&[window_report("main", sessions)], &steps, &HashMap::new());
        assert_eq!(climbed(&outcome), Vec::<&str>::new());
        assert!(outcome.steps.is_empty());
        assert!(outcome
            .plan
            .throttles
            .iter()
            .all(|each| !is_throttling(each)));
    }
}

#[test]
fn with_room_again_eases_holds_and_restores_the_lightest_stepped_down_session() {
    let steps = SubagentSteps::from([
        (key("a", "a1"), gate(LONG_HOLD_SECONDS)),
        (key("a", "finished"), SubagentStep::WrapUp),
    ]);
    let roomy = SessionReport {
        has_room: true,
        subagents: vec![subagent("a1", 5.0)],
        ..session("a")
    };
    let stepped = |id: &str, load| SessionReport {
        load: Load::new(load),
        has_room: true,
        can_step_up: true,
        ..session(id)
    };
    let outcome = round_with(
        &[
            window_report("main", vec![roomy]),
            window_report(
                "window-1",
                vec![stepped("light", 2.0), stepped("heavy", HEAVY_LOAD)],
            ),
        ],
        &steps,
        &HashMap::new(),
    );
    assert_eq!(
        outcome.steps,
        SubagentSteps::from([(key("a", "a1"), gate(10))])
    );
    assert_eq!(outcome.plan.restore, ["light"]);
}

#[test]
fn a_well_formed_plan_crosses_the_wire_and_a_malformed_one_is_refused() {
    let outcome = round(vec![session("s")]);
    let message = PacingMessage::Plan { plan: outcome.plan };
    let wire = serde_json::to_value(&message).expect("serializes");
    assert_eq!(wire["kind"], "plan");
    let parsed: Result<PacingMessage, _> = serde_json::from_value(wire);
    assert_eq!(parsed.expect("parses back"), message);
    let malformed = serde_json::json!({ "kind": "plan", "plan": { "leader": 1 } });
    assert!(serde_json::from_value::<PacingMessage>(malformed).is_err());
}

#[test]
fn writes_a_throttle_as_the_control_file_holds_it() {
    let throttle = ThrottledSession {
        session_id: SessionId::new("s"),
        window_label: WindowLabel::new("main"),
        name: "s".to_string(),
        is_blocking_spawns: false,
        subagents: vec![ThrottledSubagent {
            id: SubagentId::new("a1"),
            description: None,
            step: SubagentStep::WrapUp,
        }],
    };
    assert!(is_throttling(&throttle));
    let wire = serde_json::to_value(control_throttle(&throttle)).expect("serializes");
    assert_eq!(
        wire,
        serde_json::json!({
            "isBlockingSpawns": false,
            "subagents": { "a1": { "step": "wrapUp" } }
        })
    );
    let idle = ThrottledSession {
        subagents: Vec::new(),
        ..throttle
    };
    assert!(!is_throttling(&idle));
}

#[test]
fn what_the_exempt_sessions_spend_comes_off_before_the_others_share() {
    let continued = |load: f64| SessionReport {
        load: Load::new(load),
        is_exempt: true,
        ..session("a")
    };
    let judged = || over_pace("b", STANDARD_LOAD, SHED);
    let shared = round(vec![continued(STANDARD_LOAD), judged()]).plan.climb;
    let kept = shared
        .first()
        .and_then(|climb| climb.keep)
        .expect("a share");
    assert!((kept.get() - (1.0 - SHED * 2.0)).abs() < 1e-9);
    let crowded = round(vec![continued(STANDARD_LOAD * 3.0), judged()])
        .plan
        .climb;
    assert!(crowded.first().is_some_and(|climb| climb.is_crowded_out));
}

#[test]
fn leaves_the_lightest_session_running_when_every_one_is_due_a_rest() {
    // 40 demanded, 20 to spend: the lightest, 10, fits.
    let climb = round(vec![
        over_pace("light", STANDARD_LOAD, HALF_SHED),
        over_pace("heavy", HEAVY_LOAD, HALF_SHED),
    ])
    .plan
    .climb;
    let climbing: Vec<&SessionId> = climb.iter().map(|each| &each.session_id).collect();
    assert_eq!(climbing, vec![&SessionId::new("heavy")]);
}

#[test]
fn rests_every_session_when_even_the_lightest_costs_more_than_the_account_may_spend() {
    let climb = round(vec![
        over_pace("a", HEAVY_LOAD, 0.9),
        over_pace("b", HEAVY_LOAD, 0.9),
    ])
    .plan
    .climb;
    assert_eq!(climb.len(), 2);
}

#[test]
fn keeps_as_many_running_as_the_budget_pays_for() {
    // 105 demanded, 63 to spend: 10 and 20 fit, a third at 35 would not.
    let climb = round(vec![
        over_pace("a", 10.0, SHED),
        over_pace("b", 20.0, SHED),
        over_pace("c", 35.0, SHED),
        over_pace("d", 40.0, SHED),
    ])
    .plan
    .climb;
    let climbing: Vec<&SessionId> = climb.iter().map(|each| &each.session_id).collect();
    assert_eq!(climbing, vec![&SessionId::new("c"), &SessionId::new("d")]);
}
