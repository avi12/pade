use crate::terminal::session::registry::*;
use std::sync::mpsc;

const SETTLE_MILLISECONDS: u64 = 100;
const GENEROUS_SECONDS: u64 = 5;
const SHORT_MILLISECONDS: u64 = 50;
const SAMPLE_COLUMNS: u16 = 80;
const SAMPLE_ROWS: u16 = 24;
const DEADLINE_SECONDS: u64 = 20;

#[test]
fn a_moved_owner_is_seen_by_every_clone() {
    let owner = SessionOwner::new("w-1".to_string());
    let pump_view = owner.clone();
    owner.set("w-2").expect("set owner");
    assert!(pump_view.matches_label("w-2"));
    assert!(!pump_view.matches_label("w-1"));
    assert_eq!(pump_view.label(), "w-2");
}

#[test]
fn exit_waits_for_a_teardown_still_running() {
    let teardowns = Arc::new(Teardowns::default());
    let teardown = teardowns.begin();
    let is_finished = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let worker = {
        let is_finished = Arc::clone(&is_finished);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(SETTLE_MILLISECONDS));
            is_finished.store(true, std::sync::atomic::Ordering::SeqCst);
            drop(teardown);
        })
    };
    teardowns.wait_for_all(Duration::from_secs(GENEROUS_SECONDS));
    assert!(is_finished.load(std::sync::atomic::Ordering::SeqCst));
    worker.join().expect("worker thread");
}

#[test]
fn exit_never_waits_past_its_timeout() {
    let teardowns = Arc::new(Teardowns::default());
    let _stuck = teardowns.begin();
    let started = std::time::Instant::now();
    teardowns.wait_for_all(Duration::from_millis(SHORT_MILLISECONDS));
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn errors_keep_the_messages_the_frontend_has_always_shown() {
    assert_eq!(
        SessionError::Foreign.to_string(),
        "PTY belongs to another window"
    );
    assert_eq!(
        SessionError::Missing { id: "a".into() }.to_string(),
        "no live session a to move"
    );
    assert_eq!(
        serde_json::to_value(SessionError::Missing { id: "a".into() }).expect("serializable"),
        serde_json::json!({ "kind": "missing", "id": "a" })
    );
}

/// What the engine handed on, in order - a sink with no transport.
#[derive(Debug, PartialEq)]
enum Event {
    Output(String),
    Exited,
}

struct Collector(Mutex<mpsc::Sender<Event>>);

impl SessionEvents for Collector {
    fn output(&self, _owner: String, _id: &str, data: String, _sequence: u64) {
        if let Ok(sender) = self.0.lock() {
            let _ = sender.send(Event::Output(data));
        }
    }

    fn exited(&self, _owner: &str, _id: &str) {
        if let Ok(sender) = self.0.lock() {
            let _ = sender.send(Event::Exited);
        }
    }
}

/// The whole engine without a pipe: a real PTY runs a real command, its
/// output reaches the sink and the history, the owner check holds, and the
/// session drops out of the registry once the process exits on its own.
#[cfg(windows)]
#[test]
fn a_real_command_streams_into_history_and_is_reaped() {
    let (sender, receiver) = mpsc::channel();
    let registry = SessionRegistry::new(Arc::new(Collector(Mutex::new(sender))));
    let launch = SessionLaunch {
        command: Some("cmd".into()),
        columns: SAMPLE_COLUMNS,
        rows: SAMPLE_ROWS,
        arguments: vec!["/c".into(), "echo pade-engine-test".into()],
        ..SessionLaunch::default()
    };
    registry.spawn("s1", "main", &launch).expect("spawned");
    assert_eq!(
        registry.history("other", "s1"),
        Err(SessionError::Foreign),
        "another window is refused"
    );

    let mut said = String::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(DEADLINE_SECONDS);
    loop {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        match receiver.recv_timeout(remaining) {
            Ok(Event::Output(data)) => said.push_str(&data),
            Ok(Event::Exited) | Err(_) => break,
        }
    }
    assert!(said.contains("pade-engine-test"), "output was: {said:?}");

    loop {
        let is_still_draining = registry.count() > 0 && std::time::Instant::now() < deadline;
        if !is_still_draining {
            break;
        }

        std::thread::sleep(CHILD_POLL_INTERVAL);
    }
    assert_eq!(registry.count(), 0, "the exited session is reaped");
}

/// A killed session's pump reaching EOF after its id was respawned must not
/// announce an exit for the new session; with the id vacant or still its own,
/// it must.
#[test]
fn a_late_exit_never_ends_the_respawned_session() {
    let old = Arc::new(1_u8);
    let old_identity = Arc::downgrade(&old);
    let respawned = Arc::new(2_u8);
    let mut sessions = HashMap::from([("a".to_string(), Arc::clone(&old))]);
    assert!(!is_superseded(&sessions, "a", &old_identity));
    sessions.remove("a");
    drop(old);
    assert!(!is_superseded(&sessions, "a", &old_identity));
    sessions.insert("a".to_string(), respawned);
    assert!(is_superseded(&sessions, "a", &old_identity));
}
