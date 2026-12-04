//! What the terminal and window commands accept from the webview, as types only
//! their checks can build - the companions of `util::validated` for shapes that
//! only these commands take.

use serde::Deserialize;

use crate::util::validated::Refusal;
use crate::util::MAXIMUM_PATH_BYTES;

const MAXIMUM_PTY_DIMENSION: u16 = 1_000;
const MAXIMUM_PTY_INPUT_BYTES: usize = 1024 * 1024;
const MAXIMUM_SPAWN_ARGUMENTS: usize = 64;
const MAXIMUM_CONVERSATION_ID_BYTES: usize = 256;
const MAXIMUM_COMMAND_LINE_BYTES: usize = 16 * 1024;

/// A string type that only its check can build.
macro_rules! checked_text {
    ($(#[$meta:meta])* $name:ident, $check:expr) => {
        $(#[$meta])*
        #[derive(Debug, Clone, serde::Deserialize)]
        #[serde(try_from = "String")]
        pub(crate) struct $name(String);

        impl TryFrom<String> for $name {
            type Error = crate::util::validated::Refusal;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                $check(value.as_str())?;
                Ok(Self(value))
            }
        }

        impl std::ops::Deref for $name {
            type Target = str;

            fn deref(&self) -> &str {
                &self.0
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }
    };
}
pub(crate) use checked_text;

/// Refuse `value` when it is longer than `maximum_bytes`.
pub(crate) fn check_length(value: &str, maximum_bytes: usize) -> Result<(), Refusal> {
    if value.len() > maximum_bytes {
        return Err(Refusal::TooLong);
    }
    Ok(())
}

/// The one size limit every PTY input passes, whoever types it.
pub(crate) fn check_pty_input(data: &str) -> Result<(), Refusal> {
    check_length(data, MAXIMUM_PTY_INPUT_BYTES)
}

fn check_conversation_id(value: &str) -> Result<(), Refusal> {
    check_length(value, MAXIMUM_CONVERSATION_ID_BYTES)
}

fn check_command_line(value: &str) -> Result<(), Refusal> {
    if value.trim().is_empty() {
        return Err(Refusal::Empty);
    }
    if value.contains('\0') {
        return Err(Refusal::ForbiddenCharacter);
    }
    check_length(value, MAXIMUM_COMMAND_LINE_BYTES)
}

fn check_path_or_blank(value: &str) -> Result<(), Refusal> {
    if value.contains('\0') {
        return Err(Refusal::ForbiddenCharacter);
    }
    check_length(value, MAXIMUM_PATH_BYTES)
}

checked_text!(
    /// What is typed into a PTY: any bytes, bounded.
    PtyInput,
    check_pty_input
);
checked_text!(
    /// An agent's conversation id, as a spawn pins or resumes it.
    ConversationId,
    check_conversation_id
);
checked_text!(
    /// A task's shell command line.
    CommandLine,
    check_command_line
);
checked_text!(
    /// A directory that may be left blank, which means none in particular.
    PathOrBlank,
    check_path_or_blank
);

/// A terminal's columns or rows, within what a PTY can be opened or resized to.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(try_from = "u16")]
pub(crate) struct TerminalDimension(u16);

impl TryFrom<u16> for TerminalDimension {
    type Error = &'static str;

    fn try_from(value: u16) -> Result<Self, Self::Error> {
        if !(1..=MAXIMUM_PTY_DIMENSION).contains(&value) {
            return Err("PTY dimensions are outside the allowed range");
        }
        Ok(Self(value))
    }
}

impl From<TerminalDimension> for u16 {
    fn from(dimension: TerminalDimension) -> Self {
        dimension.0
    }
}

/// The extra arguments of a spawn, bounded so no call can hand the OS an
/// unbounded command line.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub(crate) struct SpawnArguments(Vec<String>);

impl TryFrom<Vec<String>> for SpawnArguments {
    type Error = Refusal;

    fn try_from(arguments: Vec<String>) -> Result<Self, Refusal> {
        if arguments.len() > MAXIMUM_SPAWN_ARGUMENTS {
            return Err(Refusal::TooLong);
        }
        for argument in &arguments {
            check_length(argument, MAXIMUM_PATH_BYTES)?;
        }
        Ok(Self(arguments))
    }
}

impl From<SpawnArguments> for Vec<String> {
    fn from(arguments: SpawnArguments) -> Self {
        arguments.0
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::terminal::requests::{CommandLine, SpawnArguments, TerminalDimension};

    #[test]
    fn deserializing_runs_each_check() {
        assert!(serde_json::from_value::<TerminalDimension>(json!(80)).is_ok());
        assert!(serde_json::from_value::<TerminalDimension>(json!(0)).is_err());
        assert!(serde_json::from_value::<TerminalDimension>(json!(1001)).is_err());
        assert!(serde_json::from_value::<CommandLine>(json!("bun run dev")).is_ok());
        assert!(serde_json::from_value::<CommandLine>(json!(" ")).is_err());
        assert!(serde_json::from_value::<SpawnArguments>(json!(["."])).is_ok());
        assert!(serde_json::from_value::<SpawnArguments>(json!(vec![""; 65])).is_err());
    }
}
