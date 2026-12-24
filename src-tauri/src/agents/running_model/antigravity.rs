//! Antigravity CLI (`agy`) adapter: its model catalog and each session's own
//! log.
//!
//! - Catalog: `agy models` prints one `<id>\t<label>` line per model and effort
//!   (`gemini-4-neon-high\tGemini Neon (High)`). PADE folds the effort into
//!   the model's ladder, so `gemini-4-neon` offers low to xhigh.
//! - Launch: `--model <id> --effort <level>` resolves to `<id>-<level>` for
//!   that session alone; neither is saved as the user's default.
//! - Running model: PADE gives each launch its own `--log-file`, named by the
//!   conversation id. The CLI logs `Resolving model <id>` (print mode) and
//!   `selected model override ... label="<label>"` (always) when it starts and
//!   when the model changes, and `cascade_id:<id>` - its own conversation id, which
//!   `--conversation` resumes - once a message is sent.
//! - A session launched without that flag (by a PTY host older than this
//!   adapter) still has the log `agy` keeps itself,
//!   `~/.gemini/antigravity-cli/log/cli-<time>.log`, whose first line names
//!   the process (`Starting language server process with pid <pid>`). The
//!   session's `agy` process is found under its terminal and that log adopted.
//!
//! Measured against agy on 2026-12-24 (its `--help`, `agy models` and logs).

use std::collections::HashMap;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::agents::running_model::state::{is_plain_id, record_agent_session, recorded_model};
use crate::agents::running_model::{EffortOption, ModelOption, RunningModel};
use crate::agents::ID_ANTIGRAVITY;

const LOG_FILE_FLAG: &str = "--log-file";
/// Where the per-session logs live, under PADE's data directory.
const LOG_DIRECTORY: &str = "antigravity-logs";
const LOG_EXTENSION: &str = "log";
const MODELS_SUBCOMMAND: &str = "models";
/// `agy models` asks the server; past this PADE gives up on it.
const MODELS_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a fetched catalog is reused before `agy models` runs again.
const CATALOG_LIFETIME: Duration = Duration::from_mins(10);
/// How soon a fetch that found nothing is tried again.
const FAILED_FETCH_RETRY: Duration = Duration::from_mins(1);
const RESOLVING_MARKER: &str = "Resolving model ";
const LABEL_MARKER: &str = "selected model override to backend: label=\"";
const CASCADE_MARKER: &str = "cascade_id:";
/// The executable a session's `agy` process runs.
const AGY_EXECUTABLE: &str = "agy.exe";
/// Where `agy` keeps its own per-process logs, under the home directory.
const OWN_LOG_DIRECTORY: [&str; 3] = [".gemini", "antigravity-cli", "log"];
/// The first line of an own log, naming the process that writes it.
const PROCESS_MARKER: &str = "Starting language server process with pid ";
/// How many of the newest own logs to search for a process.
const RECENT_OWN_LOGS: usize = 64;
/// Every effort level `agy --effort` accepts, lowest first (its `--help`).
const EFFORT_LADDER: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];

/// The own log adopted for each conversation launched without its own.
static ADOPTED_LOGS: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);

/// The catalog `agy models` printed last, and when.
static CATALOG: Mutex<Option<FetchedCatalog>> = Mutex::new(None);

#[derive(Debug, Clone)]
struct FetchedCatalog {
    fetched_at: Instant,
    entries: Vec<CatalogEntry>,
}

/// One `agy models` line: a model at one effort.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CatalogEntry {
    id: String,
    label: String,
}

/// A catalog id split into the model and the effort it carries.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Variant {
    model: String,
    name: String,
    effort: Option<EffortOption>,
}

/// The models `agy` offers, each with its effort ladder.
pub(super) fn options() -> Vec<ModelOption> {
    let mut options: Vec<ModelOption> = Vec::new();
    for entry in catalog() {
        let variant = variant_of(&entry);
        let existing = options.iter_mut().find(|option| option.id == variant.model);
        let Some(option) = existing else {
            options.push(ModelOption {
                id: variant.model,
                name: variant.name,
                efforts: variant.effort.into_iter().collect(),
                recommended_effort: None,
            });
            continue;
        };
        if let Some(effort) = variant.effort {
            option.efforts.push(effort);
        }
    }
    for option in &mut options {
        option.efforts.sort_by_key(|effort| ladder_rank(&effort.id));
    }
    options
}

/// The model and effort the session last logged, else the one PADE launched
/// it on.
pub(super) fn read(conversation_id: &str) -> Option<RunningModel> {
    let logged = session_log_or_adopted(conversation_id).and_then(|log| {
        crate::util::newest_in_tail(&log, |lines| newest_model_in(lines, &catalog()))
    });
    logged.or_else(|| recorded_model(conversation_id))
}

/// Prepare a launch: the session logs to its own file. A relaunch truncates
/// that file, so the conversation id it logged is kept first.
pub(super) fn attach(conversation_id: &str, arguments: &mut Vec<String>) {
    let Some(log) = session_log(conversation_id) else {
        return;
    };
    if let Some(cascade) = logged_conversation(&log) {
        record_agent_session(conversation_id, &cascade);
    }
    if let Some(directory) = log.parent() {
        if let Err(error) = std::fs::create_dir_all(directory) {
            eprintln!("pade: no Antigravity log directory: {error}");
            return;
        }
    }
    arguments.extend([
        LOG_FILE_FLAG.to_string(),
        log.to_string_lossy().into_owned(),
    ]);
}

/// Antigravity's own id for PADE's conversation, as its log names it.
pub(super) fn conversation(conversation_id: &str) -> Option<String> {
    logged_conversation(&session_log_or_adopted(conversation_id)?)
}

/// For a session without its own log, adopt the log its `agy` process (under
/// the session's `root` process) keeps itself.
pub(super) fn adopt_process_log(conversation_id: &str, root: u32) {
    let has_own_log = session_log(conversation_id).is_some_and(|log| log.is_file());
    let is_adopted = adopted_log(conversation_id).is_some_and(|log| log.is_file());
    let has_log = has_own_log || is_adopted;
    if has_log {
        return;
    }
    let processes = crate::terminal::process_tree::processes_named(root, AGY_EXECUTABLE);
    let Some(log) = own_log_of(&processes) else {
        return;
    };
    ADOPTED_LOGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get_or_insert_with(HashMap::new)
        .insert(conversation_id.to_string(), log);
}

/// Where `agy` keeps its own per-process logs.
pub(super) fn own_log_directory() -> Option<PathBuf> {
    let home = crate::util::home_directory()?;
    Some(
        OWN_LOG_DIRECTORY
            .iter()
            .fold(home, |path, part| path.join(part)),
    )
}

/// The conversation an adopted own log speaks for.
pub(super) fn session_of_own_log(path: &Path) -> Option<String> {
    ADOPTED_LOGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()?
        .iter()
        .find(|(_, log)| log.as_path() == path)
        .map(|(conversation, _)| conversation.clone())
}

fn adopted_log(conversation_id: &str) -> Option<PathBuf> {
    ADOPTED_LOGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()?
        .get(conversation_id)
        .cloned()
}

/// The session's own log when it has one, else the one adopted for it.
fn session_log_or_adopted(conversation_id: &str) -> Option<PathBuf> {
    session_log(conversation_id)
        .filter(|log| log.is_file())
        .or_else(|| adopted_log(conversation_id))
}

/// The newest own log one of `processes` writes.
fn own_log_of(processes: &[u32]) -> Option<PathBuf> {
    if processes.is_empty() {
        return None;
    }
    let mut logs: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(own_log_directory()?)
        .ok()?
        .flatten()
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    logs.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    logs.into_iter()
        .take(RECENT_OWN_LOGS)
        .map(|(_, log)| log)
        .find(|log| logging_process(log).is_some_and(|process| processes.contains(&process)))
}

/// The process an own log's first line names.
fn logging_process(log: &Path) -> Option<u32> {
    let mut first_line = String::new();
    std::io::BufReader::new(std::fs::File::open(log).ok()?)
        .read_line(&mut first_line)
        .ok()?;
    process_in(&first_line)
}

fn process_in(line: &str) -> Option<u32> {
    let (_, process) = line.split_once(PROCESS_MARKER)?;
    process.trim().parse().ok()
}

/// Where the per-session logs live.
pub(super) fn log_directory() -> Option<PathBuf> {
    Some(crate::util::pade_data_directory()?.join(LOG_DIRECTORY))
}

/// The conversation a changed path in the log directory speaks for.
pub(super) fn session_of_log(path: &Path) -> Option<String> {
    let is_session_log =
        path.extension()? == LOG_EXTENSION && path.parent()? == log_directory()?.as_path();
    if !is_session_log {
        return None;
    }
    Some(path.file_stem()?.to_str()?.to_string())
}

fn session_log(conversation_id: &str) -> Option<PathBuf> {
    let is_plain = is_plain_id(conversation_id);
    if !is_plain {
        return None;
    }
    Some(log_directory()?.join(format!("{conversation_id}.{LOG_EXTENSION}")))
}

fn logged_conversation(log: &Path) -> Option<String> {
    crate::util::newest_in_tail(log, newest_conversation_in)
}

fn newest_conversation_in(lines: &str) -> Option<String> {
    lines.lines().rev().find_map(|line| {
        let (_, rest) = line.split_once(CASCADE_MARKER)?;
        let id: String = rest
            .chars()
            .take_while(|character| character.is_ascii_hexdigit() || *character == '-')
            .collect();
        let is_id = !id.is_empty();
        is_id.then_some(id)
    })
}

/// The newest model a log names, by id or by the label the catalog maps.
fn newest_model_in(lines: &str, labels: &[CatalogEntry]) -> Option<RunningModel> {
    lines.lines().rev().find_map(|line| {
        if let Some((_, id)) = line.split_once(RESOLVING_MARKER) {
            return Some(running_model(&variant_of_id(id.trim())));
        }
        let (_, rest) = line.split_once(LABEL_MARKER)?;
        let label = rest.split('"').next()?;
        let entry = labels.iter().find(|entry| entry.label == label)?;
        Some(running_model(&variant_of(entry)))
    })
}

fn running_model(variant: &Variant) -> RunningModel {
    RunningModel {
        model: variant.model.clone(),
        effort: variant.effort.as_ref().map(|effort| effort.id.clone()),
    }
}

/// The catalog, fetched again once it is older than [`CATALOG_LIFETIME`]. A
/// failed fetch keeps the last one and is retried after [`FAILED_FETCH_RETRY`],
/// so the reads a log write triggers don't each run `agy models`. An
/// interactive session logs only the model's label, which this maps to its id.
fn catalog() -> Vec<CatalogEntry> {
    let cached = CATALOG
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let is_fresh = cached.as_ref().is_some_and(|catalog| {
        let lifetime = if catalog.entries.is_empty() {
            FAILED_FETCH_RETRY
        } else {
            CATALOG_LIFETIME
        };
        catalog.fetched_at.elapsed() < lifetime
    });
    let previous = cached.map_or_else(Vec::new, |catalog| catalog.entries);
    if is_fresh {
        return previous;
    }

    let fetched = fetch_catalog();
    let entries = if fetched.is_empty() {
        previous
    } else {
        fetched
    };
    *CATALOG.lock().unwrap_or_else(PoisonError::into_inner) = Some(FetchedCatalog {
        fetched_at: Instant::now(),
        entries: entries.clone(),
    });
    entries
}

fn fetch_catalog() -> Vec<CatalogEntry> {
    let Some(executable) =
        crate::agents::command_for_id(ID_ANTIGRAVITY).and_then(crate::agents::program)
    else {
        return Vec::new();
    };
    let mut command = crate::util::command(executable);
    command.arg(MODELS_SUBCOMMAND);
    let Some(run) = crate::util::capture_within(command, MODELS_TIMEOUT) else {
        return Vec::new();
    };
    if !run.is_success {
        return Vec::new();
    }
    parse_catalog(&run.stdout)
}

/// Every `<id>\t<label>` line; anything else (a progress line) is skipped.
fn parse_catalog(output: &str) -> Vec<CatalogEntry> {
    output
        .lines()
        .filter_map(|line| {
            let (id, label) = line.trim().split_once('\t')?;
            let is_entry = !id.is_empty() && !label.is_empty();
            is_entry.then(|| CatalogEntry {
                id: id.to_string(),
                label: label.to_string(),
            })
        })
        .collect()
}

/// A catalog entry split by its label: `Gemini Neon (High)` with id
/// `gemini-4-neon-high` is `gemini-4-neon` at `high`. A parenthesis that isn't
/// an effort (`Orchestrator (Neon)`) leaves the entry whole.
fn variant_of(entry: &CatalogEntry) -> Variant {
    let split = entry
        .label
        .strip_suffix(')')
        .and_then(|label| label.rsplit_once(" ("))
        .and_then(|(name, effort_label)| {
            let effort = effort_label.to_lowercase();
            let model = entry.id.strip_suffix(&format!("-{effort}"))?;
            let is_effort = EFFORT_LADDER.contains(&effort.as_str());
            is_effort.then(|| Variant {
                model: model.to_string(),
                name: name.to_string(),
                effort: Some(EffortOption {
                    id: effort.clone(),
                    name: effort_label.to_string(),
                }),
            })
        });
    split.unwrap_or_else(|| Variant {
        model: entry.id.clone(),
        name: entry.label.clone(),
        effort: None,
    })
}

/// A logged id split by its suffix alone, when no label names it.
fn variant_of_id(id: &str) -> Variant {
    let split = EFFORT_LADDER.iter().find_map(|effort| {
        let model = id.strip_suffix(&format!("-{effort}"))?;
        Some(Variant {
            model: model.to_string(),
            name: model.to_string(),
            effort: Some(EffortOption::plain(effort)),
        })
    });
    split.unwrap_or_else(|| Variant {
        model: id.to_string(),
        name: id.to_string(),
        effort: None,
    })
}

fn ladder_rank(effort: &str) -> usize {
    EFFORT_LADDER
        .iter()
        .position(|level| *level == effort)
        .unwrap_or(EFFORT_LADDER.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODELS: &str = "Fetching available models...\n\
        gemini-4-neon-high\tGemini Neon (High)\n\
        gemini-4-neon-low\tGemini Neon (Low)\n\
        gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n";

    #[test]
    fn an_effort_in_the_label_joins_the_model_s_ladder() {
        let entries = parse_catalog(MODELS);
        assert_eq!(entries.len(), 3);
        let neon = variant_of(&entries[0]);
        assert_eq!(neon.model, "gemini-4-neon");
        assert_eq!(neon.name, "Gemini Neon");
        assert_eq!(neon.effort.map(|effort| effort.id).as_deref(), Some("high"));
    }

    #[test]
    fn a_parenthesis_that_is_no_effort_leaves_the_model_whole() {
        let entries = parse_catalog(MODELS);
        let orchestrator = variant_of(&entries[2]);
        assert_eq!(orchestrator.model, "gemini-pro-orchestrator-neon");
        assert_eq!(orchestrator.effort, None);
    }

    #[test]
    fn the_newest_logged_model_wins_by_id_or_by_label() {
        let labels = parse_catalog(MODELS);
        let log = "I1 model_resolver.go:107] Resolving model claude-sonnet-5-5-medium\n\
            I2 model_config_manager.go:507] Propagating selected model override to backend: label=\"Gemini Neon (Low)\"\n";
        let running = newest_model_in(log, &labels).expect("a model");
        assert_eq!(running.model, "gemini-4-neon");
        assert_eq!(running.effort.as_deref(), Some("low"));

        let by_id = newest_model_in(log.lines().next().unwrap(), &labels).expect("a model");
        assert_eq!(by_id.model, "claude-sonnet-5-5");
        assert_eq!(by_id.effort.as_deref(), Some("medium"));
    }

    #[test]
    fn an_own_log_names_its_process_on_the_first_line() {
        let line = "I1224 22:29:16.517403      82 server.go:4119] Starting language server process with pid 85404\n";
        assert_eq!(process_in(line), Some(85_404));
        assert_eq!(process_in("I1224 resolver.go:87] Model ID x"), None);
    }

    #[test]
    fn the_logged_conversation_is_the_newest_cascade() {
        let log = "latency map[blocking:false cascade_id:0051af8c-bc64 cascade_s:1]\n\
            latency map[cascade_id:7728f5fa-4ab1 x]\n";
        assert_eq!(
            newest_conversation_in(log).as_deref(),
            Some("7728f5fa-4ab1")
        );
    }
}
