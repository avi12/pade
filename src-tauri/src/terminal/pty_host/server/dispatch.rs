//! Answering an attached app's requests against the session engine. The slow
//! requests run concurrently; every other request is answered in arrival order
//! by one worker ([`answer_in_order`]), which keeps each session's keystrokes in
//! order.

use std::sync::Arc;

use tokio::sync::mpsc;

use crate::terminal::pty_host::protocol::{HostMessage, Outcome, Request, RequestFrame};
use crate::terminal::session::registry::SessionRegistry;

pub(super) fn answer_in_order(
    registry: &Arc<SessionRegistry>,
    mut queue: mpsc::Receiver<RequestFrame>,
    outbound: &mpsc::Sender<HostMessage>,
) {
    while let Some(frame) = queue.blocking_recv() {
        if outbound.blocking_send(answer(registry, frame)).is_err() {
            return;
        }
    }
}

pub(super) fn answer(registry: &Arc<SessionRegistry>, frame: RequestFrame) -> HostMessage {
    HostMessage::Reply {
        request_id: frame.request_id,
        outcome: outcome_of(registry, frame.request),
    }
}

/// Run one request against the engine. Blocking for the slow ones (see
/// `Request::is_long_running`).
pub(super) fn outcome_of(registry: &Arc<SessionRegistry>, request: Request) -> Outcome {
    let done = |()| Outcome::Done;
    let result = match request {
        Request::Spawn { id, owner, launch } => registry.spawn(&id, &owner, &launch).map(done),
        Request::Write { owner, id, data } => registry.write(&owner, &id, &data).map(done),
        Request::Resize {
            owner,
            id,
            columns,
            rows,
        } => registry.resize(&owner, &id, columns, rows).map(done),
        Request::Kill { owner, id } => registry.kill(&owner, &id).map(done),
        Request::List { owner } => registry
            .list(owner.as_deref())
            .map(|sessions| Outcome::Sessions { sessions }),
        Request::History { owner, id } => registry
            .history(&owner, &id)
            .map(|snapshot| Outcome::History { snapshot }),
        Request::Transcript { owner, id } => registry
            .transcript(&owner, &id)
            .map(|text| Outcome::Transcript { text }),
        Request::RootProcessId { owner, id } => registry
            .root_process_id(&owner, &id)
            .map(|process_id| Outcome::RootProcessId { process_id }),
        Request::Transfer { from, to, ids } => registry.transfer(&from, &to, &ids).map(done),
        Request::KillOwned { owner } => {
            registry.kill_owned(&owner);
            Ok(Outcome::Done)
        }
        Request::KillAll => {
            registry.kill_all();
            Ok(Outcome::Done)
        }
    };
    result.unwrap_or_else(|error| Outcome::Failed { error })
}
