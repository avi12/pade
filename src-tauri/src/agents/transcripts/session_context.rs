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
//! Two other readers of the same log live beside it: the newest `/goal` a
//! session set (`goal`) and the web addresses it has worked with (`links`).
//!
//! Only Claude is resolved here on purpose. Codex records its model too, but it
//! writes no per-turn token accounting this can read, and its only on-screen
//! counters come from tool output - handing it a window would re-arm the false
//! handoff fixed in `context.svelte.ts` (a stray tool-output token ÷ a real
//! window). It needs its own trustworthy source first.

use crate::util::off_worker_or_default;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::agents::registry::boundary::AgentCommand;
use crate::agents::ID_CLAUDE;
use crate::util::validated::Identifier;
use crate::util::{json_string_field, newest_in_tail};

mod goal;
mod links;

use goal::newest_goal_in;
pub(crate) use links::session_links;
#[cfg(test)]
use links::{addresses_in, is_conversation_entry};

/// The kind of log entry the user's own turns are - shared by the readers that
/// tell a conversation's own entries from the app's furniture.
pub(in crate::agents) const USER_ENTRY_KIND: &str = "user";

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
pub(in crate::agents) struct LogLine {
    pub(in crate::agents) message: Option<LogMessage>,
    /// The reasoning effort the session runs at, stamped beside every turn.
    effort: Option<String>,
    /// When the line was written, RFC 3339 UTC.
    pub(in crate::agents) timestamp: Option<String>,
    /// The API request a reply came back on - with the message id, what tells
    /// one reply apart from the repeated lines of its content blocks.
    #[serde(rename = "requestId")]
    pub(in crate::agents) request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::agents) struct LogMessage {
    pub(in crate::agents) id: Option<String>,
    pub(in crate::agents) model: Option<String>,
    pub(in crate::agents) usage: Option<TokenUsage>,
}

/// Claude's placeholder model on turns it writes itself (an API error, an
/// interrupt) - not a model anything ran on.
pub(in crate::agents) const SYNTHETIC_MODEL: &str = "<synthetic>";

/// The token accounting an assistant turn records. Every count is optional
/// because the same log carries other message shapes. The wire names all carry
/// a `_tokens` suffix this struct drops - the type already says what they count.
#[derive(Debug, Deserialize)]
pub(in crate::agents) struct TokenUsage {
    #[serde(rename = "input_tokens")]
    pub(in crate::agents) input: Option<u64>,
    #[serde(rename = "output_tokens")]
    pub(in crate::agents) output: Option<u64>,
    #[serde(rename = "cache_read_input_tokens")]
    pub(in crate::agents) cache_read: Option<u64>,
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
    pub(in crate::agents) fn cache_writes(&self) -> (u64, u64) {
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
    off_worker_or_default(move || {
        let conversation_id = conversation_id.as_ref().map(Identifier::as_str);
        let log = claude_session_log(command.as_str(), conversation_id)?;
        Some(SessionContext {
            used_tokens: newest_in_tail(&log, newest_occupied_in),
            window_tokens: first_model_field(&log).and_then(|model| window_for_model(&model)),
        })
    })
    .await
}

/// The condition of the newest `/goal` the session set, or `None` when it set
/// none or its newest `/goal` cleared one - what a handoff carries over to the
/// successor after clearing it here. Off the UI thread: it reads the log.
#[tauri::command]
pub(crate) async fn agent_session_goal(
    command: AgentCommand,
    conversation_id: Option<Identifier>,
) -> Option<String> {
    off_worker_or_default(move || {
        let conversation_id = conversation_id.as_ref().map(Identifier::as_str);
        let log = claude_session_log(command.as_str(), conversation_id)?;
        newest_goal_in(&std::fs::read_to_string(log).ok()?)
    })
    .await
}

/// The model and effort Claude's own log says the newest real turn of
/// `conversation_id` ran on - the fallback for a session launched before PADE
/// attached its hooks (see `running_model`).
pub(crate) fn logged_claude_turn(conversation_id: &str) -> Option<TurnProfile> {
    let log = claude_session_log(ID_CLAUDE, Some(conversation_id))?;
    newest_in_tail(&log, newest_turn_in)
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
pub(in crate::agents) fn claude_session_log(
    command: &str,
    conversation_id: Option<&str>,
) -> Option<PathBuf> {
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
