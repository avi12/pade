//! The submits handed to a window and waiting for its answer, each under a
//! server-side request id (never the editor's, which two editors could share).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::oneshot;

use crate::workspace::ide::bridge::server::Delivery;

/// How long a window has to type a submit and answer, before the editor is
/// told it was not delivered. The editor waits 40 s overall.
pub(crate) const ANSWER_DEADLINE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(crate) struct PendingAnswers {
    next_request_id: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Delivery>>>,
}

impl PendingAnswers {
    fn waiting(&self) -> std::sync::MutexGuard<'_, HashMap<u64, oneshot::Sender<Delivery>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Hand a submit to a window with `ask` (given the request id, `false` when
    /// it could not be handed over) and wait up to `deadline` for its answer.
    pub(crate) async fn await_answer(
        &self,
        deadline: Duration,
        ask: impl FnOnce(u64) -> bool,
    ) -> Delivery {
        let request_id = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.waiting().insert(request_id, sender);
        let delivery = if ask(request_id) {
            tokio::time::timeout(deadline, receiver)
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or(Delivery::NotDelivered)
        } else {
            Delivery::NotDelivered
        };
        self.waiting().remove(&request_id);
        delivery
    }

    /// The window's answer to `request_id`. One that comes after the deadline
    /// finds nobody waiting and is dropped.
    pub(crate) fn answer(&self, request_id: u64, delivery: Delivery) {
        let Some(sender) = self.waiting().remove(&request_id) else {
            return;
        };
        // The receiver is gone only when its deadline passed just now.
        let _ = sender.send(delivery);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::workspace::ide::bridge::answers::*;

    const SHORT_DEADLINE: Duration = Duration::from_millis(30);
    const LONG_DEADLINE: Duration = Duration::from_secs(5);

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
    }

    #[test]
    fn a_silent_window_is_not_delivered() {
        let answers = PendingAnswers::default();
        let delivery = runtime().block_on(answers.await_answer(SHORT_DEADLINE, |_| true));
        assert_eq!(delivery, Delivery::NotDelivered);
        assert!(answers.waiting().is_empty(), "the wait is forgotten");
    }

    #[test]
    fn a_submit_that_could_not_be_handed_over_is_not_delivered() {
        let answers = PendingAnswers::default();
        let delivery = runtime().block_on(answers.await_answer(SHORT_DEADLINE, |_| false));
        assert_eq!(delivery, Delivery::NotDelivered);
    }

    #[test]
    fn the_windows_answer_ends_the_wait() {
        let answers = Arc::new(PendingAnswers::default());
        let answering = Arc::clone(&answers);
        let delivery = runtime().block_on(answers.await_answer(LONG_DEADLINE, |id| {
            answering.answer(id, Delivery::Delivered);
            true
        }));
        assert_eq!(delivery, Delivery::Delivered);
        answers.answer(0, Delivery::SessionGone);
    }
}
