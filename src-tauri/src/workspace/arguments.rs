//! The registry ids the workspace commands take, which `util::validated` has no
//! type for.

use crate::util::validated::{check_text, checked_text};

fn check_agent_id(value: &str) -> Result<(), &'static str> {
    crate::agents::command_for_id(value)
        .map(|_| ())
        .ok_or("unknown agent")
}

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
    use crate::workspace::arguments::AgentId;

    #[test]
    fn only_a_registered_agent_is_an_agent_id() {
        assert!(AgentId::try_from("claude".to_string()).is_ok());
        assert!(AgentId::try_from("shell".to_string()).is_err());
    }
}
