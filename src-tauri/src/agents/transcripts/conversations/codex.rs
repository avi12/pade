//! Codex's recorded conversations: the interactive rollouts whose
//! `session_meta` names the project as their `cwd`, titled from
//! `session_index.jsonl`.

use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::sync::LazyLock;
use std::time::SystemTime;

use crate::agents::registry::resume::{
    first_line, rollout_files, InteractiveSession, CODEX_SESSIONS_DIRECTORY,
};
use crate::agents::running_model::session_resume_arguments;
use crate::agents::transcripts::parsed_files::ParsedFiles;
use crate::agents::{codex_home, ID_CODEX};
use crate::util::milliseconds_since_unix_epoch;

use crate::agents::transcripts::conversations::records::ThreadNameRecord;
use crate::agents::transcripts::conversations::{
    modified_time, newest, non_blank, records, RecordedConversation,
};

/// Each rollout's metadata parse, kept until the file is written again.
static CODEX_SESSIONS: LazyLock<ParsedFiles<Option<InteractiveSession>>> =
    LazyLock::new(ParsedFiles::default);

pub(in crate::agents) const CODEX_SESSION_INDEX: &str = "session_index.jsonl";

/// The interactive session a Codex rollout records, `None` for a oneshot.
fn codex_session(path: &Path, modified: SystemTime) -> Option<InteractiveSession> {
    CODEX_SESSIONS.get_or_parse(path, modified, |path| {
        InteractiveSession::from_metadata_line(&first_line(path)?)
    })
}

/// Where a Codex rollout's interactive session ran - how a change to it names
/// its project.
pub(in crate::agents) fn codex_rollout_cwd(path: &Path) -> Option<String> {
    Some(codex_session(path, modified_time(path)?)?.cwd().to_string())
}

pub(super) fn codex_conversations(project: &str) -> Vec<RecordedConversation> {
    let Some(home) = codex_home() else {
        return Vec::new();
    };
    let titles = codex_titles(&home.join(CODEX_SESSION_INDEX));
    newest(rollout_files(&home.join(CODEX_SESSIONS_DIRECTORY)))
        .filter_map(|(modified, path)| {
            let session_id = codex_session(&path, modified)?.id_in(project)?;
            Some(RecordedConversation {
                agent_id: ID_CODEX,
                title: titles.get(&session_id).cloned(),
                updated_at: milliseconds_since_unix_epoch(modified),
                resume_arguments: session_resume_arguments(ID_CODEX, session_id.clone())
                    .unwrap_or_default(),
                conversation_id: session_id,
            })
        })
        .collect()
}

/// Codex's thread names by session id; a later line renames an earlier one.
pub(in crate::agents) fn codex_titles(index: &Path) -> HashMap<String, String> {
    let Ok(file) = File::open(index) else {
        return HashMap::new();
    };
    records::<ThreadNameRecord>(BufReader::new(file))
        .filter_map(|record| Some((non_blank(record.id)?, non_blank(record.thread_name)?)))
        .collect()
}
