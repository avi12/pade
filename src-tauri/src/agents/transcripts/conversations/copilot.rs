//! Copilot's recorded conversations: the `~/.copilot/session-state/<id>/`
//! folders, titled by the `cwd` and `summary` of their `workspace.yaml`.

use std::sync::LazyLock;

use crate::agents::running_model::copilot_session_root;
use crate::agents::transcripts::parsed_files::ParsedFiles;
use crate::agents::ID_COPILOT;
use crate::util::milliseconds_since_unix_epoch;
use crate::util::same_path;

use crate::agents::transcripts::conversations::{modified_time, newest, RecordedConversation};

/// Each workspace file's parse, kept until the file is written again.
static COPILOT_WORKSPACES: LazyLock<ParsedFiles<Option<CopilotWorkspace>>> =
    LazyLock::new(ParsedFiles::default);

pub(in crate::agents) const COPILOT_WORKSPACE_FILE: &str = "workspace.yaml";
const COPILOT_CWD_KEY: &str = "cwd:";
const COPILOT_SUMMARY_KEY: &str = "summary:";
/// The indicators of a YAML block scalar (`summary: |-`), whose value is on
/// the indented lines below.
const YAML_BLOCK_SCALAR_INDICATORS: [char; 2] = ['|', '>'];
const MARKDOWN_HEADING_MARK: char = '#';

/// The two fields of a Copilot `workspace.yaml` the list reads.
#[derive(Clone)]
struct CopilotWorkspace {
    cwd: String,
    summary: Option<String>,
}

/// The summary Copilot titled a workspace's session with.
pub(in crate::agents) fn copilot_workspace_summary(path: &std::path::Path) -> Option<String> {
    let workspace =
        COPILOT_WORKSPACES.get_or_parse(path, modified_time(path)?, copilot_workspace)?;
    workspace.summary
}

/// Where a Copilot workspace's session ran - how a change to it names its
/// project.
pub(in crate::agents) fn copilot_workspace_cwd(path: &std::path::Path) -> Option<String> {
    let workspace =
        COPILOT_WORKSPACES.get_or_parse(path, modified_time(path)?, copilot_workspace)?;
    Some(workspace.cwd)
}

fn copilot_workspace(path: &std::path::Path) -> Option<CopilotWorkspace> {
    let workspace = std::fs::read_to_string(path).ok()?;
    Some(CopilotWorkspace {
        cwd: yaml_value(&workspace, COPILOT_CWD_KEY)?,
        summary: yaml_value(&workspace, COPILOT_SUMMARY_KEY),
    })
}

pub(super) fn copilot_conversations(project: &str) -> Vec<RecordedConversation> {
    let Some(Ok(entries)) = copilot_session_root().map(std::fs::read_dir) else {
        return Vec::new();
    };
    let workspaces = entries
        .flatten()
        .map(|entry| entry.path().join(COPILOT_WORKSPACE_FILE))
        .filter_map(|path| Some((modified_time(&path)?, path)))
        .collect();

    newest(workspaces)
        .filter_map(|(modified, path)| {
            let workspace = COPILOT_WORKSPACES.get_or_parse(&path, modified, copilot_workspace)?;
            if !same_path(&workspace.cwd, project) {
                return None;
            }

            Some(RecordedConversation {
                agent_id: ID_COPILOT,
                conversation_id: path.parent()?.file_name()?.to_str()?.to_string(),
                title: workspace.summary,
                updated_at: milliseconds_since_unix_epoch(modified),
                resume_arguments: Vec::new(),
            })
        })
        .collect()
}

/// A top-level scalar of Copilot's flat `workspace.yaml`, its quotes dropped.
/// A block scalar (a summary Copilot copied from a multi-line prompt) yields
/// its first line, a markdown heading's marks dropped.
pub(super) fn yaml_value(yaml: &str, key: &str) -> Option<String> {
    let mut lines = yaml.lines();
    let value = lines.find_map(|line| line.strip_prefix(key))?.trim();
    let is_block_scalar = value.starts_with(YAML_BLOCK_SCALAR_INDICATORS);
    if is_block_scalar {
        return lines
            .take_while(|line| line.is_empty() || line.starts_with(char::is_whitespace))
            .map(|line| line.trim().trim_start_matches(MARKDOWN_HEADING_MARK).trim())
            .find(|line| !line.is_empty())
            .map(str::to_string);
    }

    let value = value.trim_matches('"');
    (!value.is_empty()).then(|| value.replace("\\\\", "\\"))
}
