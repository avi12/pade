//! An agent session's context fill, read off disk instead of scraped off the
//! terminal.
//!
//! The terminal is not a reliable source for this. Claude Code only renders its
//! context indicator once a session is within 20k tokens of the compaction
//! threshold - roughly the last 3% of the window - so for the whole life of a
//! normal session there is simply no percentage on screen to parse, and the
//! frontend's byte/token fallbacks answer with something unrelated to the real
//! fill. The agent's own session log carries the truth on every turn: the
//! `usage` block of the newest assistant message is exactly what the next
//! request will re-send.
//!
//! So this module answers both halves of the fraction from durable sources:
//! the USED tokens from that log, and the WINDOW from the model the same log
//! records, sized by the live models.dev catalog. Nothing about model→window is
//! hardcoded.
//!
//! Only Claude is resolved here on purpose. Codex records its model too, but it
//! writes no per-turn token accounting this can read, and its only on-screen
//! counters come from tool output - handing it a window would re-arm the false
//! handoff fixed in `context.svelte.ts` (a stray tool-output token ÷ a real
//! window). It needs its own trustworthy source first.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::agents::boundary::AgentCommand;
use crate::agents::ID_CLAUDE;
use crate::util::validated::Identifier;
use crate::util::{json_string_field, newest_in_tail};

/// The live model catalog. Public, unauthenticated JSON: provider → model id →
/// `limit.context` (the window in tokens).
const MODELS_CATALOG_URL: &str = "https://models.dev/api.json";
/// Refresh the catalog at most this often, so a session that re-reads its
/// context on every turn doesn't refetch 3 MB each time.
const CATALOG_TTL: Duration = Duration::from_hours(6);

/// One provider block of the models.dev catalog - only the field we read.
#[derive(Debug, Deserialize)]
struct CatalogProvider {
    models: HashMap<String, CatalogModel>,
}

#[derive(Debug, Deserialize)]
struct CatalogModel {
    limit: Option<CatalogLimit>,
}

#[derive(Debug, Deserialize)]
struct CatalogLimit {
    context: Option<u64>,
}

/// One line of an agent session log - only the shape the token accounting and
/// the turn's model and effort live in. Every other field is ignored. Shared
/// with `token_burn`, which sums the same accounting over a recent window.
#[derive(Debug, Deserialize)]
pub(super) struct LogLine {
    pub(super) message: Option<LogMessage>,
    /// The reasoning effort the session runs at, stamped beside every turn.
    effort: Option<String>,
    /// When the line was written, RFC 3339 UTC.
    pub(super) timestamp: Option<String>,
    /// The API request a reply came back on - with the message id, what tells
    /// one reply apart from the repeated lines of its content blocks.
    #[serde(rename = "requestId")]
    pub(super) request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LogMessage {
    pub(super) id: Option<String>,
    pub(super) model: Option<String>,
    pub(super) usage: Option<TokenUsage>,
}

/// Claude's placeholder model on turns it writes itself (an API error, an
/// interrupt) - not a model anything ran on.
pub(super) const SYNTHETIC_MODEL: &str = "<synthetic>";

/// The token accounting an assistant turn records. Every count is optional
/// because the same log carries other message shapes. The wire names all carry
/// a `_tokens` suffix this struct drops - the type already says what they count.
#[derive(Debug, Deserialize)]
pub(super) struct TokenUsage {
    #[serde(rename = "input_tokens")]
    pub(super) input: Option<u64>,
    #[serde(rename = "output_tokens")]
    pub(super) output: Option<u64>,
    #[serde(rename = "cache_read_input_tokens")]
    pub(super) cache_read: Option<u64>,
    #[serde(rename = "cache_creation_input_tokens")]
    cache_written: Option<u64>,
    /// The cache writes split by how long they live - priced differently.
    #[serde(rename = "cache_creation")]
    cache_written_by_lifetime: Option<CacheWrites>,
}

/// How a turn's cache writes split between the two cache lifetimes.
#[derive(Debug, Deserialize)]
struct CacheWrites {
    #[serde(rename = "ephemeral_5m_input_tokens")]
    five_minute: Option<u64>,
    #[serde(rename = "ephemeral_1h_input_tokens")]
    one_hour: Option<u64>,
}

impl TokenUsage {
    /// The turn's cache writes as (five-minute, one-hour) tokens. A log with no
    /// split, or a split short of the total, counts the rest as five-minute
    /// writes - the lifetime a cache write gets unless asked for longer.
    pub(super) fn cache_writes(&self) -> (u64, u64) {
        let total = self.cache_written.unwrap_or_default();
        let one_hour = self
            .cache_written_by_lifetime
            .as_ref()
            .and_then(|split| split.one_hour)
            .unwrap_or_default();
        let five_minute = self
            .cache_written_by_lifetime
            .as_ref()
            .and_then(|split| split.five_minute)
            .unwrap_or_default();
        let unsplit = total.saturating_sub(one_hour + five_minute);
        (five_minute + unsplit, one_hour)
    }

    /// What the conversation occupies after this turn: everything the next
    /// request re-sends - the uncached input, the cached prefix it reads back,
    /// the prefix it just wrote, and the reply it just produced. Cache reads
    /// dominate a long session, which is why a counter of streamed tokens alone
    /// under-reports the fill so badly.
    fn occupied(&self) -> Option<u64> {
        let input = self.input?;
        Some(
            input
                + self.output.unwrap_or_default()
                + self.cache_read.unwrap_or_default()
                + self.cache_written.unwrap_or_default(),
        )
    }
}

/// A session's context fill as the agent itself accounts for it. Each half is
/// optional: a session whose first turn hasn't been written yet has a model but
/// no usage, and a catalog that can't be reached leaves the window unknown
/// while the used count is still good.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionContext {
    used_tokens: Option<u64>,
    window_tokens: Option<u64>,
}

/// What a turn ran on, as the log records it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct TurnProfile {
    pub model: String,
    pub effort: Option<String>,
}

/// The session's context fill, or `None` when the agent keeps no readable log
/// for it. Off the UI thread: it reads a file and may make a network call.
#[tauri::command]
pub(crate) async fn agent_session_context(
    command: AgentCommand,
    conversation_id: Option<Identifier>,
) -> Option<SessionContext> {
    tauri::async_runtime::spawn_blocking(move || {
        let conversation_id = conversation_id.as_ref().map(Identifier::as_str);
        let log = claude_session_log(command.as_str(), conversation_id)?;
        Some(SessionContext {
            used_tokens: newest_in_tail(&log, newest_occupied_in),
            window_tokens: first_model_field(&log).and_then(|model| window_for_model(&model)),
        })
    })
    .await
    .ok()
    .flatten()
}

/// The condition of the newest `/goal` the session set, or `None` when it set
/// none or its newest `/goal` cleared one - what a handoff carries over to the
/// successor after clearing it here. Off the UI thread: it reads the log.
#[tauri::command]
pub(crate) async fn agent_session_goal(
    command: AgentCommand,
    conversation_id: Option<Identifier>,
) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conversation_id = conversation_id.as_ref().map(Identifier::as_str);
        let log = claude_session_log(command.as_str(), conversation_id)?;
        newest_goal_in(&std::fs::read_to_string(log).ok()?)
    })
    .await
    .ok()
    .flatten()
}

/// How Claude records a typed slash command in its log.
const GOAL_COMMAND_NAME: &str = "<command-name>/goal</command-name>";
const COMMAND_ARGUMENTS_START: &str = "<command-args>";
const COMMAND_ARGUMENTS_END: &str = "</command-args>";
/// The `/goal` arguments that clear a goal rather than set one.
const GOAL_CLEARING_ARGUMENTS: &[&str] = &["clear", "stop", "off", "reset", "none", "cancel"];

/// The newest `/goal` condition in a log's JSON lines, read from the user's own
/// entries only - a tool result quoting a `/goal` line never counts.
fn newest_goal_in(lines: &str) -> Option<String> {
    let arguments = lines
        .lines()
        .rev()
        .filter(|line| line.contains(GOAL_COMMAND_NAME))
        .find_map(goal_arguments_of)?;
    let is_clearing = arguments.is_empty()
        || GOAL_CLEARING_ARGUMENTS
            .iter()
            .any(|clearing| arguments.eq_ignore_ascii_case(clearing));
    (!is_clearing).then_some(arguments)
}

/// The arguments of the `/goal` command a user log entry records.
fn goal_arguments_of(line: &str) -> Option<String> {
    let entry: UserEntry = serde_json::from_str(line).ok()?;
    let is_user_entry = entry.kind == USER_ENTRY_KIND;
    if !is_user_entry {
        return None;
    }
    let text = match &entry.message.content {
        UserContent::Text(text) => text.as_str(),
        UserContent::Blocks(blocks) => blocks
            .iter()
            .filter_map(|block| block.text.as_deref())
            .find(|text| text.contains(GOAL_COMMAND_NAME))?,
    };
    let (_, after_command) = text.split_once(GOAL_COMMAND_NAME)?;
    let (_, after_start) = after_command.split_once(COMMAND_ARGUMENTS_START)?;
    let (arguments, _) = after_start.split_once(COMMAND_ARGUMENTS_END)?;
    Some(arguments.trim().to_string())
}

/// The kind of log entry the user's own turns are.
const USER_ENTRY_KIND: &str = "user";

/// A log entry, as far as a typed command in it goes.
#[derive(Debug, Deserialize)]
struct UserEntry {
    #[serde(rename = "type")]
    kind: String,
    message: UserMessage,
}

#[derive(Debug, Deserialize)]
struct UserMessage {
    content: UserContent,
}

/// A user turn's content: plain text, or blocks of which the text ones count.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum UserContent {
    Text(String),
    Blocks(Vec<ContentBlock>),
}

#[derive(Debug, Deserialize)]
struct ContentBlock {
    text: Option<String>,
}

/// The model and effort Claude's own log says the newest real turn of
/// `conversation_id` ran on - the fallback for a session launched before PADE
/// attached its hooks (see `running_model`).
pub(crate) fn logged_claude_turn(conversation_id: &str) -> Option<TurnProfile> {
    let log = claude_session_log(ID_CLAUDE, Some(conversation_id))?;
    newest_in_tail(&log, newest_turn_in)
}

/// The log entry kinds that belong to the conversation itself - what was said,
/// what the tools returned, and the links Claude recorded (`pr-link`). The
/// rest of a log (tool schemas, system attachments, settings) is the app's
/// own furniture and full of addresses no one worked with.
const CONVERSATION_ENTRY_KINDS: &[&str] = &[USER_ENTRY_KIND, "assistant", "pr-link"];
/// How many of a project's most recent other session logs on the same branch
/// add their links - a resumed session continues in a fresh log that doesn't
/// carry the earlier ones.
const EARLIER_LOGS_SEARCHED: usize = 30;
/// Links kept per log, newest last.
const LINKS_PER_LOG: usize = 40;
/// What marks a log entry's branch.
const GIT_BRANCH_FIELD: &str = "gitBranch";
const WEB_ADDRESS_START: &str = "https://";
/// Where an address embedded in log text ends: whitespace, or a character
/// JSON, Markdown or a sentence wraps it in.
const ADDRESS_ENDS: &[char] = &[
    '"', '\'', '\\', '`', '<', '>', '(', ')', '[', ']', '{', '}', '|', ',',
];
/// Punctuation a sentence leaves stuck to the end of an address.
const TRAILING_PUNCTUATION: &[char] = &['.', ':', ';', '!', '?'];

/// One log entry's kind, read without parsing the rest of it.
#[derive(Deserialize)]
struct EntryKind {
    #[serde(rename = "type")]
    kind: String,
}

/// The web addresses a conversation has worked with, newest first - links it
/// opened, created or was shown, from its own log and the earlier logs of the
/// same project on the same branch. Read off Claude's own logs, so nothing is
/// looked up; whatever kind of address it is, a pull request, a CI run, a
/// deploy, it is simply an address the session knows.
pub(crate) fn session_links(conversation_id: &str) -> Vec<String> {
    let Some(log) = claude_session_log(ID_CLAUDE, Some(conversation_id)) else {
        return Vec::new();
    };
    let mut logs = vec![log.clone()];
    logs.extend(earlier_logs_on_branch(&log));

    let mut links: Vec<String> = Vec::new();
    for each_log in &logs {
        for link in links_of(each_log).into_iter().rev() {
            if !links.contains(&link) {
                links.push(link);
            }
        }
    }
    links
}

/// The project's other logs on `log`'s branch, newest first.
fn earlier_logs_on_branch(log: &Path) -> Vec<PathBuf> {
    let (Some(branch), Some(folder)) = (branch_of(log), log.parent()) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut earlier: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path != log
                && path
                    .extension()
                    .is_some_and(|extension| extension == "jsonl")
        })
        .filter_map(|path| Some((std::fs::metadata(&path).ok()?.modified().ok()?, path)))
        .collect();
    earlier.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    earlier
        .into_iter()
        .take(EARLIER_LOGS_SEARCHED)
        .map(|(_, path)| path)
        .filter(|path| branch_of(path).as_deref() == Some(branch.as_str()))
        .collect()
}

/// The branch a log's newest entry was written on.
fn branch_of(log: &Path) -> Option<String> {
    newest_in_tail(log, |tail| {
        tail.lines()
            .rev()
            .find_map(|line| json_string_field(line, GIT_BRANCH_FIELD))
            .filter(|branch| !branch.is_empty())
    })
}

/// Each log's links, kept until the log changes - a link can sit megabytes
/// back, so a log is read through once per change, not once per summary.
type ReadLinks = (std::time::SystemTime, Vec<String>);
static LOG_LINKS: std::sync::LazyLock<Mutex<HashMap<PathBuf, ReadLinks>>> =
    std::sync::LazyLock::new(Default::default);

/// The distinct addresses in a log's conversation entries, oldest first, the
/// last [`LINKS_PER_LOG`] of them.
fn links_of(log: &Path) -> Vec<String> {
    let Some(modified) = std::fs::metadata(log)
        .and_then(|metadata| metadata.modified())
        .ok()
    else {
        return Vec::new();
    };
    let cached = LOG_LINKS.lock().ok().and_then(|links| {
        let (read_at, links) = links.get(log)?;
        (*read_at == modified).then(|| links.clone())
    });
    if let Some(links) = cached {
        return links;
    }

    let mut links: Vec<String> = Vec::new();
    if let Ok(file) = File::open(log) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            if !is_conversation_entry(&line) {
                continue;
            }
            for address in addresses_in(&line) {
                links.retain(|known| known != address);
                links.push(address.to_string());
            }
        }
    }
    let kept = links.split_off(links.len().saturating_sub(LINKS_PER_LOG));
    if let Ok(mut cache) = LOG_LINKS.lock() {
        cache.insert(log.to_path_buf(), (modified, kept.clone()));
    }
    kept
}

/// Whether a log line is one of the conversation's own entries. A line with no
/// address at all is skipped before it is parsed.
fn is_conversation_entry(line: &str) -> bool {
    line.contains(WEB_ADDRESS_START)
        && serde_json::from_str::<EntryKind>(line)
            .is_ok_and(|entry| CONVERSATION_ENTRY_KINDS.contains(&entry.kind.as_str()))
}

/// Every web address written in `text`, in order.
fn addresses_in(text: &str) -> Vec<&str> {
    text.match_indices(WEB_ADDRESS_START)
        .filter_map(|(start, _)| {
            let rest = &text[start..];
            let end = rest
                .find(|character: char| {
                    character.is_whitespace() || ADDRESS_ENDS.contains(&character)
                })
                .unwrap_or(rest.len());
            let address = rest[..end].trim_end_matches(TRAILING_PUNCTUATION);
            (address.len() > WEB_ADDRESS_START.len()).then_some(address)
        })
        .collect()
}

/// Where Claude keeps `conversation_id`'s transcript, when it has one yet.
pub(crate) fn claude_transcript(conversation_id: &str) -> Option<PathBuf> {
    claude_session_log(ID_CLAUDE, Some(conversation_id))
}

/// The session log Claude keeps for `conversation_id`: the transcript its hooks
/// last named (a resumed session logs under Claude's own new id), else
/// `~/.claude/projects/<encoded-cwd>/<conversation-id>.jsonl`. The id is unique,
/// so the project directory is matched by scanning rather than by re-deriving
/// Claude's path encoding. The one place this file is located; see the module
/// note on why only Claude is resolved.
pub(super) fn claude_session_log(command: &str, conversation_id: Option<&str>) -> Option<PathBuf> {
    let is_other_command = command != ID_CLAUDE;
    if is_other_command {
        return None;
    }
    let conversation_id = conversation_id?;
    // A resumed session goes on in a log under Claude's own new id; its hooks
    // name that file. The pinned id's log is only the first session's.
    if let Some(reported) = crate::agents::running_model::reported_transcript(conversation_id) {
        return Some(reported);
    }

    let projects = crate::agents::claude_projects_directory()?;
    let log_name = format!("{conversation_id}.jsonl");
    std::fs::read_dir(projects)
        .ok()?
        .flatten()
        .map(|project| project.path().join(&log_name))
        .find(|log| log.is_file())
}

/// The newest complete usage total in a chunk of JSON lines.
fn newest_occupied_in(lines: &str) -> Option<u64> {
    lines.lines().rev().find_map(|line| {
        serde_json::from_str::<LogLine>(line)
            .ok()?
            .message?
            .usage?
            .occupied()
    })
}

/// The model and effort of the newest real turn in a chunk of JSON lines - the
/// newest, not the first, so a mid-session `/model` or `/effort` switch shows.
fn newest_turn_in(lines: &str) -> Option<TurnProfile> {
    lines.lines().rev().find_map(turn_from_line)
}

/// The turn one log line records, unless it has no model or Claude wrote it
/// itself.
fn turn_from_line(line: &str) -> Option<TurnProfile> {
    let parsed = serde_json::from_str::<LogLine>(line).ok()?;
    let model = parsed.message?.model?;
    let is_real_turn = model != SYNTHETIC_MODEL;
    is_real_turn.then_some(TurnProfile {
        model,
        effort: parsed.effort,
    })
}

/// The first `"model":"…"` value in a JSON-lines log - Claude stamps it on every
/// assistant turn, so an early line carries it and the scan stops there instead
/// of reading a multi-megabyte transcript whole.
fn first_model_field(log: &Path) -> Option<String> {
    BufReader::new(File::open(log).ok()?)
        .lines()
        .map_while(Result::ok)
        .find_map(|line| model_field(&line))
}

/// The value of a `"model":"…"` pair in one line of JSON, without a full parse.
fn model_field(line: &str) -> Option<String> {
    json_string_field(line, MODEL_FIELD)
}

const MODEL_FIELD: &str = "model";

/// The catalog flattened to model id → context window, cached for the run. A
/// model resold by several providers collapses to the largest reported window -
/// its true size, not a reseller's tighter cap.
static CATALOG: Mutex<Option<(Instant, HashMap<String, u64>)>> = Mutex::new(None);

/// The window models.dev reports for `model`, refreshing the catalog when the
/// cached copy has aged past the TTL.
fn window_for_model(model: &str) -> Option<u64> {
    {
        let cache = CATALOG.lock().ok()?;
        if let Some((fetched_at, windows)) = cache.as_ref() {
            let is_fresh = fetched_at.elapsed() < CATALOG_TTL;
            if is_fresh {
                return windows.get(model).copied();
            }
        }
    }

    // The fetch is a multi-megabyte network call; it runs with the cache
    // unlocked so a slow models.dev never queues every other session's read
    // behind it. Two sessions racing past a stale cache may both fetch - the
    // later write simply wins, and both answers are equally fresh. A failed
    // fetch answers from the stale copy: a model's window doesn't change, and
    // no window at all hands the session's fill to the screen's guesses.
    let Some(windows) = fetch_catalog() else {
        let cache = CATALOG.lock().ok()?;
        return cache
            .as_ref()
            .and_then(|(_, windows)| windows.get(model).copied());
    };
    let window = windows.get(model).copied();
    *CATALOG.lock().ok()? = Some((Instant::now(), windows));
    window
}

/// Fetch and flatten the models.dev catalog to model id → largest context window.
fn fetch_catalog() -> Option<HashMap<String, u64>> {
    let body = ureq::get(MODELS_CATALOG_URL)
        .call()
        .ok()?
        .body_mut()
        .read_to_string()
        .ok()?;
    let providers: HashMap<String, CatalogProvider> = serde_json::from_str(&body).ok()?;

    let mut windows: HashMap<String, u64> = HashMap::new();
    for provider in providers.values() {
        for (model, entry) in &provider.models {
            let Some(context) = entry.limit.as_ref().and_then(|limit| limit.context) else {
                continue;
            };
            let slot = windows.entry(model.clone()).or_default();
            *slot = (*slot).max(context);
        }
    }

    (!windows.is_empty()).then_some(windows)
}

#[cfg(test)]
mod tests;
