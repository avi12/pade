//! What PADE knows about each agent CLI: its definition, which are installed,
//! the boundary a command crosses to reach it, its keybindings and how to
//! resume a conversation.

pub(in crate::agents) mod boundary;
pub(in crate::agents) mod definitions;
pub(crate) mod detection;
pub(crate) mod keybindings;
pub(crate) mod resume;
