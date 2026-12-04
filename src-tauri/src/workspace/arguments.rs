//! The command arguments `util::validated` has no type for, declared the same
//! way: serde builds each one only through its check.

use crate::util::MAXIMUM_PATH_BYTES;

/// A string type that only its check can build.
macro_rules! checked_text {
    ($(#[$meta:meta])* $name:ident, $check:expr) => {
        $(#[$meta])*
        #[derive(serde::Deserialize)]
        #[serde(try_from = "String")]
        pub(crate) struct $name(String);

        impl TryFrom<String> for $name {
            type Error = &'static str;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                $check(&value)?;
                Ok(Self(value))
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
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

/// Bounded text that may be empty.
pub(crate) fn check_optional_text(value: &str) -> Result<(), &'static str> {
    if value.len() > MAXIMUM_PATH_BYTES {
        return Err("the value is too long");
    }
    if value.contains('\0') {
        return Err("the value holds a character it can't");
    }
    Ok(())
}

/// Bounded text that says something.
pub(crate) fn check_text(value: &str) -> Result<(), &'static str> {
    if value.trim().is_empty() {
        return Err("the value is empty");
    }
    check_optional_text(value)
}

fn check_agent_id(value: &str) -> Result<(), &'static str> {
    crate::agents::command_for_id(value)
        .map(|_| ())
        .ok_or("unknown agent")
}

checked_text!(
    /// Text a field may leave empty.
    #[derive(Debug)]
    OptionalText,
    check_optional_text
);
checked_text!(
    /// The id of an agent in the agent registry.
    #[derive(Debug)]
    AgentId,
    check_agent_id
);
checked_text!(
    /// An editor's id: a registry entry's, or a user-added `added-` one.
    #[derive(Debug)]
    EditorId,
    check_text
);

#[cfg(test)]
mod tests {
    use crate::workspace::arguments::{AgentId, OptionalText};

    #[test]
    fn only_a_registered_agent_is_an_agent_id() {
        assert!(AgentId::try_from("claude".to_string()).is_ok());
        assert!(AgentId::try_from("shell".to_string()).is_err());
    }

    #[test]
    fn optional_text_may_be_empty_but_never_holds_a_nul() {
        assert!(OptionalText::try_from(String::new()).is_ok());
        assert!(OptionalText::try_from("a\0b".to_string()).is_err());
    }
}
