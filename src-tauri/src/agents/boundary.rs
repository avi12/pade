//! The agent commands' own boundary types, beside the shared ones in
//! `util::validated`: serde builds each only through its check.

use serde::Deserialize;

use crate::util::MAXIMUM_PATH_BYTES;

/// The executable a session runs, by name or path, as detection reported it.
/// Empty when a window has no active session to name one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct AgentCommand(String);

impl AgentCommand {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for AgentCommand {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let is_unusable = value.len() > MAXIMUM_PATH_BYTES || value.contains('\0');
        if is_unusable {
            return Err("that agent command isn't valid");
        }
        Ok(Self(value))
    }
}

/// A model as an agent's catalog names it. Not held to a character set: each
/// vendor's ids carry whatever that vendor likes.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct ModelId(String);

impl ModelId {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ModelId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let is_unusable =
            value.trim().is_empty() || value.len() > MAXIMUM_PATH_BYTES || value.contains('\0');
        if is_unusable {
            return Err("that model id isn't valid");
        }
        Ok(Self(value))
    }
}

#[cfg(test)]
mod tests {
    use crate::agents::boundary::{AgentCommand, ModelId};

    #[test]
    fn a_command_may_be_empty_but_never_holds_a_nul() {
        assert!(AgentCommand::try_from(String::new()).is_ok());
        assert!(AgentCommand::try_from("claude".to_string()).is_ok());
        assert!(AgentCommand::try_from("a\0b".to_string()).is_err());
    }

    #[test]
    fn a_model_id_is_never_blank() {
        assert!(ModelId::try_from("cloudflare/@cf/llama".to_string()).is_ok());
        assert!(ModelId::try_from(" ".to_string()).is_err());
    }
}
