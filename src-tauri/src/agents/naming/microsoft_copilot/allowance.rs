//! When Copilot's spent allowance is asked again: at the reset time the hub's
//! metering reports, kept on disk so a restart spends no message relearning it.
//! The in-memory pause loads from that file once at startup and holds until the
//! reset, so a stale file left by an earlier build gates naming until it is gone.

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::pacing::math::reset_time::usage_reset_time;
use crate::pacing::math::units::EpochMilliseconds;
use crate::util::{pade_data_directory, since_unix_epoch, write_json_atomically};

/// How long Copilot is left alone when the hub names no believable reset.
const SPENT_ALLOWANCE_PAUSE: Duration = Duration::from_hours(1);
/// The allowance is a daily one, so a reset more than a day away is not
/// believed. The extra hour absorbs a local clock that runs behind.
const LONGEST_BELIEVABLE_WAIT: Duration = Duration::from_hours(25);
const MILLISECONDS_PER_SECOND: f64 = 1000.0;
const PAUSE_FILE: &str = "copilot-allowance.json";

/// The moment the hub says the allowance comes back, built only from a
/// timestamp that states its zone.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct ResetTime(EpochMilliseconds);

impl TryFrom<String> for ResetTime {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        usage_reset_time(Some(&value))
            .map(Self)
            .ok_or("that is not a reset time")
    }
}

/// A spent allowance being waited out.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pause {
    until: EpochMilliseconds,
    /// Whether `until` is the hub's own reset, so it can be told to the user.
    is_reset_stated: bool,
}

/// What a window is told about a pause.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NamingPause {
    returns_at: Option<EpochMilliseconds>,
}

impl Pause {
    fn starting(now: EpochMilliseconds, reset: Option<ResetTime>) -> Self {
        let believed = reset
            .map(|ResetTime(until)| until)
            .filter(|until| is_believable(now, *until));
        Self {
            until: believed.unwrap_or_else(|| later_by(now, SPENT_ALLOWANCE_PAUSE)),
            is_reset_stated: believed.is_some(),
        }
    }

    /// Whether this still holds at `now`. A stored pause further off than any
    /// believable one is dropped, so a bad file or a clock set back can't
    /// switch naming off for good.
    fn holds_at(self, now: EpochMilliseconds) -> bool {
        is_believable(now, self.until)
    }
}

fn later_by(now: EpochMilliseconds, span: Duration) -> EpochMilliseconds {
    EpochMilliseconds::new(now.get() + span.as_secs_f64() * MILLISECONDS_PER_SECOND)
}

fn is_believable(now: EpochMilliseconds, until: EpochMilliseconds) -> bool {
    until > now && until <= later_by(now, LONGEST_BELIEVABLE_WAIT)
}

fn now() -> EpochMilliseconds {
    later_by(EpochMilliseconds::new(0.0), since_unix_epoch())
}

fn pause_file() -> Option<PathBuf> {
    Some(pade_data_directory()?.join(PAUSE_FILE))
}

fn stored_pause(file: &Path) -> Option<Pause> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

static PAUSE: LazyLock<Mutex<Option<Pause>>> =
    LazyLock::new(|| Mutex::new(pause_file().and_then(|file| stored_pause(&file))));

fn pause() -> MutexGuard<'static, Option<Pause>> {
    PAUSE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Note that the allowance is spent, until `reset` when it is believable.
pub(super) fn remember_spent(reset: Option<ResetTime>) {
    let started = Pause::starting(now(), reset);
    *pause() = Some(started);
    let Some(file) = pause_file() else {
        return;
    };
    // Without the file the pause still holds until PADE closes.
    if let Err(error) = write_json_atomically(&file, &started) {
        eprintln!("[pade] copilot: could not keep the allowance pause: {error}");
    }
}

/// The pause in force, `None` when Copilot can be asked.
pub(crate) fn naming_pause() -> Option<NamingPause> {
    let held = (*pause()).filter(|held| held.holds_at(now()))?;
    Some(NamingPause {
        returns_at: held.is_reset_stated.then_some(held.until),
    })
}

#[cfg(test)]
mod tests {
    use crate::agents::naming::microsoft_copilot::allowance::*;

    const NOW: &str = "2026-10-21T15:00:00Z";

    fn moment(iso: &str) -> EpochMilliseconds {
        usage_reset_time(Some(iso)).expect("a timestamp")
    }

    fn reset(iso: &str) -> Option<ResetTime> {
        ResetTime::try_from(iso.to_string()).ok()
    }

    #[test]
    fn a_stated_reset_is_waited_for() {
        let held = Pause::starting(moment(NOW), reset("2026-10-22T00:00:00+00:00"));
        assert_eq!(
            held,
            Pause {
                until: moment("2026-10-22T00:00:00Z"),
                is_reset_stated: true,
            }
        );
        assert!(held.holds_at(moment("2026-10-21T23:59:00Z")));
        assert!(!held.holds_at(moment("2026-10-22T00:00:00Z")));
    }

    #[test]
    fn no_reset_or_an_implausible_one_falls_back_to_the_hour() {
        let fallback = Pause {
            until: moment("2026-10-21T16:00:00Z"),
            is_reset_stated: false,
        };
        for stated in [
            None,
            reset("soon"),
            reset("2026-10-21T14:00:00Z"),
            reset("2026-11-01T00:00:00Z"),
        ] {
            assert_eq!(Pause::starting(moment(NOW), stated), fallback, "{stated:?}");
        }
    }

    #[test]
    fn a_pause_survives_on_disk() {
        let file = std::env::temp_dir().join(format!("pade-allowance-{}", std::process::id()));
        let held = Pause::starting(moment(NOW), reset("2026-10-22T00:00:00Z"));
        write_json_atomically(&file, &held).expect("write");
        assert_eq!(stored_pause(&file), Some(held));
        std::fs::remove_file(&file).expect("clean up");
    }
}
