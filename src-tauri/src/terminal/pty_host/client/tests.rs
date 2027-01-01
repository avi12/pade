use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use tokio::sync::mpsc;

use crate::terminal::pty_host::client::connection::{Connection, SessionLedger};

fn test_connection() -> Connection {
    let (outbound, _queue) = mpsc::channel(1);
    Connection {
        outbound,
        pending: Mutex::new(HashMap::new()),
        next_request_id: AtomicU64::new(1),
        is_open: AtomicBool::new(true),
        known_sessions: Mutex::new(SessionLedger::default()),
    }
}

#[test]
fn a_closed_connection_reports_each_known_session_once() {
    let connection = test_connection();
    connection.note_session("a", "main");
    connection.note_session("b", "w-1");
    connection.note_session("b", "w-2");
    connection.forget_session("a");
    assert_eq!(
        connection.close(),
        HashMap::from([("b".to_string(), "w-2".to_string())])
    );
    assert!(connection.close().is_empty());
    assert!(!connection.is_open.load(Ordering::Acquire));
}

/// A session that exits before its spawn's reply is read must not be noted by
/// that reply, or a later host loss reports a second, fake exit.
#[test]
fn an_exit_before_the_spawn_reply_keeps_the_session_gone() {
    let connection = test_connection();
    connection.expect_session("a");
    connection.forget_session("a");
    connection.note_session("a", "main");
    connection.move_session("a", "w-2");
    assert!(connection.close().is_empty());
}

/// A respawn of an id whose earlier session exited early is noted again.
#[test]
fn a_respawn_clears_the_early_exit_mark() {
    let connection = test_connection();
    connection.forget_session("a");
    connection.expect_session("a");
    connection.note_session("a", "main");
    assert_eq!(
        connection.close(),
        HashMap::from([("a".to_string(), "main".to_string())])
    );
}
