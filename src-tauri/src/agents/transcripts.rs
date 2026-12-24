//! Reading what agents recorded: their conversations and the watch that keeps
//! the lists live, the prompts a user typed, a session's context fill and
//! goal, the tokens it burned, its summary, compaction and the parsed-file
//! cache they share.

pub(crate) mod compaction;
pub(crate) mod conversation_watch;
pub(crate) mod conversations;
pub(crate) mod parsed_files;
pub(crate) mod session_context;
pub(crate) mod summary;
pub(crate) mod token_burn;
pub(crate) mod user_prompts;
