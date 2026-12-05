//! Forwarding a session's output to the attached app.

use std::sync::Mutex;

use tokio::sync::mpsc;

use crate::terminal::pty_host::protocol::HostMessage;
use crate::terminal::session::output::SessionEvents;

/// Forwards session output to the attached app, if there is one. With none,
/// output is not lost: the session's history keeps it for the next attach.
#[derive(Default)]
pub(super) struct HostEvents {
    client: Mutex<Option<mpsc::Sender<HostMessage>>>,
}

impl HostEvents {
    pub(super) fn attach(&self, sender: mpsc::Sender<HostMessage>) {
        if let Ok(mut client) = self.client.lock() {
            *client = Some(sender);
        }
    }

    pub(super) fn detach(&self) {
        if let Ok(mut client) = self.client.lock() {
            *client = None;
        }
    }

    /// Hand `message` to the attached app, waiting while its queue is full.
    /// Called only from session threads, never from an async task.
    fn send(&self, message: HostMessage) {
        let sender = self.client.lock().ok().and_then(|client| client.clone());
        let Some(sender) = sender else {
            return;
        };
        // A closed queue means the app just detached; the history has the chunk.
        let _ = sender.blocking_send(message);
    }
}

impl SessionEvents for HostEvents {
    fn output(&self, owner: &str, id: &str, data: &str, sequence: u64) {
        self.send(HostMessage::Output {
            id: id.to_string(),
            owner: owner.to_string(),
            data: data.to_string(),
            sequence,
        });
    }

    fn exited(&self, owner: &str, id: &str) {
        self.send(HostMessage::Exited {
            id: id.to_string(),
            owner: owner.to_string(),
        });
    }
}
