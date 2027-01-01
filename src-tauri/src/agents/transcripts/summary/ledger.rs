//! The one place a dashboard summary is paid for. It asks only while the
//! dashboard is watched, one at a time across every window, and never about a
//! prompt it has already asked.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Mutex, PoisonError, TryLockError};

use crate::agents::naming::microsoft_copilot::NoReply;

/// What asking for a summary came to.
#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub(crate) enum SummaryReply {
    Written(String),
    /// Looked at, with no summary to give. Not worth asking again until the
    /// session is due again.
    #[default]
    Nothing,
    /// Not looked at: the dashboard is not in front, or another summary is
    /// being written.
    Deferred,
}

/// Where a summary comes from, and whether anyone is there to read it.
pub(super) struct Sources<'a> {
    pub(super) is_watched: &'a dyn Fn() -> bool,
    pub(super) copilot: &'a dyn Fn(&str) -> Result<String, NoReply>,
    pub(super) agent: &'a dyn Fn(&str) -> Option<String>,
    pub(super) tidy: &'a dyn Fn(&str) -> Option<String>,
}

/// What a session was last asked about, and what came of it.
struct Asked {
    prompt: u64,
    text: Option<String>,
}

fn reply_of(text: Option<String>) -> SummaryReply {
    text.map_or(SummaryReply::Nothing, SummaryReply::Written)
}

/// Every session's last paid-for summary, and the turn a summary being paid
/// for holds. Two locks, so a summary already paid for is answered at once even
/// while another session's is being written.
#[derive(Default)]
pub(super) struct SummaryLedger {
    answers: Mutex<HashMap<String, Asked>>,
    /// Held across one paid ask: summaries take turns, and one that finds the
    /// turn taken is deferred rather than queued.
    turn: Mutex<()>,
}

impl SummaryLedger {
    fn answered(&self, session: &str, hash: u64) -> Option<SummaryReply> {
        let answers = self.answers.lock().unwrap_or_else(PoisonError::into_inner);
        let last = answers.get(session).filter(|last| last.prompt == hash)?;
        Some(reply_of(last.text.clone()))
    }

    pub(super) fn ask(&self, session: &str, prompt: &str, sources: &Sources<'_>) -> SummaryReply {
        let mut hasher = DefaultHasher::new();
        prompt.hash(&mut hasher);
        let hash = hasher.finish();
        if let Some(reply) = self.answered(session, hash) {
            return reply;
        }
        let _turn = match self.turn.try_lock() {
            Ok(turn) => turn,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return SummaryReply::Deferred,
        };
        if let Some(reply) = self.answered(session, hash) {
            return reply;
        }
        if !(sources.is_watched)() {
            return SummaryReply::Deferred;
        }

        let copilot = (sources.copilot)(prompt);
        let is_chat_spent = !matches!(copilot, Err(NoReply::NotAsked));
        let mut text = copilot.ok().and_then(|raw| (sources.tidy)(&raw));
        if text.is_none() {
            if (sources.is_watched)() {
                text = (sources.agent)(prompt);
            } else if !is_chat_spent {
                return SummaryReply::Deferred;
            }
        }

        self.answers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                session.to_string(),
                Asked {
                    prompt: hash,
                    text: text.clone(),
                },
            );
        reply_of(text)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use crate::agents::naming::microsoft_copilot::NoReply;
    use crate::agents::transcripts::summary::ledger::{Sources, SummaryLedger, SummaryReply};

    const SUMMARY: &str = "Fixed the toast wording";

    /// Fake sources that count what they were asked.
    struct Fake {
        is_watched: Cell<bool>,
        copilot: Result<&'static str, NoReply>,
        is_left_during_chat: bool,
        chats: Cell<u32>,
        agent_runs: Cell<u32>,
    }

    impl Fake {
        fn answering(copilot: Result<&'static str, NoReply>) -> Self {
            Self {
                is_watched: Cell::new(true),
                copilot,
                is_left_during_chat: false,
                chats: Cell::new(0),
                agent_runs: Cell::new(0),
            }
        }

        fn ask(&self, ledger: &SummaryLedger, prompt: &str) -> SummaryReply {
            ledger.ask(
                "session",
                prompt,
                &Sources {
                    is_watched: &|| self.is_watched.get(),
                    copilot: &|_| {
                        self.chats.set(self.chats.get() + 1);
                        self.is_watched.set(!self.is_left_during_chat);
                        self.copilot.map(str::to_string)
                    },
                    agent: &|_| {
                        self.agent_runs.set(self.agent_runs.get() + 1);
                        None
                    },
                    tidy: &|raw| Some(raw.to_string()),
                },
            )
        }
    }

    fn written() -> SummaryReply {
        SummaryReply::Written(SUMMARY.to_string())
    }

    #[test]
    fn nothing_is_asked_while_unwatched() {
        let fake = Fake::answering(Ok(SUMMARY));
        fake.is_watched.set(false);
        let ledger = SummaryLedger::default();
        assert_eq!(fake.ask(&ledger, "one"), SummaryReply::Deferred);
        assert_eq!((fake.chats.get(), fake.agent_runs.get()), (0, 0));

        fake.is_watched.set(true);
        assert_eq!(fake.ask(&ledger, "one"), written());
    }

    #[test]
    fn an_unchanged_prompt_spends_nothing_more() {
        let fake = Fake::answering(Ok(SUMMARY));
        let ledger = SummaryLedger::default();
        assert_eq!(fake.ask(&ledger, "one"), written());
        assert_eq!(fake.ask(&ledger, "one"), written());
        assert_eq!(fake.chats.get(), 1);

        assert_eq!(fake.ask(&ledger, "two"), written());
        assert_eq!(fake.chats.get(), 2);
    }

    #[test]
    fn an_unusable_reply_is_not_asked_for_again() {
        let fake = Fake::answering(Err(NoReply::Unusable));
        let ledger = SummaryLedger::default();
        assert_eq!(fake.ask(&ledger, "one"), SummaryReply::Nothing);
        assert_eq!(fake.ask(&ledger, "one"), SummaryReply::Nothing);
        assert_eq!((fake.chats.get(), fake.agent_runs.get()), (1, 1));
    }

    #[test]
    fn leaving_before_the_chat_is_sent_defers_without_a_fallback() {
        let fake = Fake {
            is_left_during_chat: true,
            ..Fake::answering(Err(NoReply::NotAsked))
        };
        assert_eq!(
            fake.ask(&SummaryLedger::default(), "one"),
            SummaryReply::Deferred
        );
        assert_eq!(fake.agent_runs.get(), 0);
    }

    #[test]
    fn leaving_during_a_spent_chat_starts_no_fallback_and_no_second_chat() {
        let fake = Fake {
            is_left_during_chat: true,
            ..Fake::answering(Err(NoReply::Unusable))
        };
        let ledger = SummaryLedger::default();
        assert_eq!(fake.ask(&ledger, "one"), SummaryReply::Nothing);
        fake.is_watched.set(true);
        assert_eq!(fake.ask(&ledger, "one"), SummaryReply::Nothing);
        assert_eq!((fake.chats.get(), fake.agent_runs.get()), (1, 0));
    }

    #[test]
    fn a_second_summary_waits_for_the_one_being_written() {
        let ledger = SummaryLedger::default();
        let second = Fake::answering(Ok(SUMMARY));
        assert_eq!(second.ask(&ledger, "paid"), written());
        let first = ledger.ask(
            "other",
            "one",
            &Sources {
                is_watched: &|| true,
                copilot: &|_| {
                    assert_eq!(second.ask(&ledger, "two"), SummaryReply::Deferred);
                    assert_eq!(second.ask(&ledger, "paid"), written());
                    Ok(SUMMARY.to_string())
                },
                agent: &|_| None,
                tidy: &|raw| Some(raw.to_string()),
            },
        );
        assert_eq!(first, written());
        assert_eq!(second.chats.get(), 1);
    }
}
