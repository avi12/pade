//! Tells the windows the moment a project's recorded conversations may have
//! changed - a conversation started, renamed (`/rename`, Claude's generated
//! title), grown, or replaced by a handoff's successor - so the sidebar's
//! `/resume` lists stay live instead of waiting for a re-read.
//!
//! One watcher for the whole app sees the agents' own stores:
//!
//!   * Claude Code - `~/.claude/projects`, one folder per encoded project, so a
//!     change names its project through the projects the windows have listed;
//!   * Codex - its `sessions` tree, whose rollouts name their project by the
//!     `cwd` on their first line, and `session_index.jsonl` (titles), which
//!     names none, so it announces a change to every one;
//!   * Copilot - each `workspace.yaml` names its project by its `cwd`; a
//!     session folder appearing or going announces to every one.
//!
//! A transcript is appended on every token batch, so announcements are
//! throttled per project on their own thread: the first change goes out at
//! once, later ones within `EMISSION_INTERVAL` are folded into one more
//! announcement at the end of it, so the newest state is never missed.
//!
//! An agent installed while PADE runs has no store folder yet, so the watch
//! waits on the nearest folder above it that exists and arms the store the
//! moment it appears, announcing it to every listed project.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::agents::registry::resume::{CODEX_SESSIONS_DIRECTORY, ROLLOUT_EXTENSION};
use crate::agents::running_model::copilot_session_root;
use crate::agents::transcripts::conversations::{
    codex_rollout_cwd, copilot_workspace_cwd, CODEX_SESSION_INDEX, COPILOT_WORKSPACE_FILE,
    TRANSCRIPT_EXTENSION,
};
use crate::agents::{claude_projects_directory, codex_home};
use crate::util::{encode_project, same_path};

const CHANGED_EVENT: &str = "agent-conversations://changed";
/// The least time between two announcements for one project.
const EMISSION_INTERVAL: Duration = Duration::from_secs(1);

/// Every project a window has asked `agent_conversations` about, as it asked -
/// the only way back from Claude's lossy encoded folder name to a path.
/// Copy-on-write: the watcher takes a cheap `Arc` snapshot per file event
/// instead of cloning the set, and a listing that names a known project
/// changes nothing.
static LISTED_PROJECTS: LazyLock<Mutex<Arc<HashSet<String>>>> = LazyLock::new(Default::default);

/// Remember that a window lists `project`, so a change in its Claude folder
/// can be announced under the path the window knows it by.
pub(in crate::agents) fn remember_listed_project(project: &str) {
    let mut listed = LISTED_PROJECTS
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if listed.contains(project) {
        return;
    }
    Arc::make_mut(&mut listed).insert(project.to_string());
}

/// Watch every agent's conversation store and announce changes, throttled.
/// Without the watch the sidebar still re-reads when its chats change, so a
/// watcher that can't be created is reported and the app goes on.
pub(crate) fn init(app: &AppHandle) {
    let stores = watched_stores();
    let routes = stores.clone();
    let (sender, receiver) = mpsc::channel();
    let emitter = app.clone();
    std::thread::spawn(move || announce_throttled(&receiver, &emitter));

    let watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else { return };
        if event.kind.is_access() {
            return;
        }
        let listed = Arc::clone(
            &LISTED_PROJECTS
                .lock()
                .unwrap_or_else(PoisonError::into_inner),
        );
        for path in &event.paths {
            let messages = changed_scopes(path, &routes, &listed, session_cwd)
                .into_iter()
                .map(WatchMessage::Changed)
                .chain(may_hold_store(path, &routes).then_some(WatchMessage::StoreMayHaveAppeared));
            for message in messages {
                // The receiving thread lives as long as the app; a failed send
                // means it is shutting down, with nobody left to tell.
                if sender.send(message).is_err() {
                    return;
                }
            }
        }
    });
    let watcher = match watcher {
        Ok(watcher) => watcher,
        Err(error) => {
            eprintln!("pade: the conversation watch could not start: {error}");
            return;
        }
    };
    let mut store_watcher = StoreWatcher {
        watcher,
        waiting: stores,
        watched_ancestors: HashSet::new(),
    };
    store_watcher.arm_waiting();
    app.manage(ConversationWatch {
        watcher: Mutex::new(store_watcher),
    });
}

/// Keeps the watch alive for the app's lifetime; dropping it ends the watch.
struct ConversationWatch {
    watcher: Mutex<StoreWatcher>,
}

/// The watcher and the stores it could not watch yet because their folder does
/// not exist.
struct StoreWatcher {
    watcher: RecommendedWatcher,
    /// Stores still waiting for their folder to appear.
    waiting: Vec<(PathBuf, ConversationStore)>,
    /// The folders watched in a waiting store's place, each tried once, so a
    /// failure is reported once.
    watched_ancestors: HashSet<PathBuf>,
}

impl StoreWatcher {
    /// Watch every waiting store whose folder now exists, and in place of each
    /// one that does not, the nearest folder above it that does, so its
    /// appearing is seen. Returns whether a store was newly armed.
    fn arm_waiting(&mut self) -> bool {
        let mut is_any_armed = false;
        for (directory, store) in std::mem::take(&mut self.waiting) {
            match self.arm(&directory, store) {
                Arming::Armed => is_any_armed = true,
                Arming::Waiting => self.waiting.push((directory, store)),
                Arming::Failed => {}
            }
        }
        is_any_armed
    }

    fn arm(&mut self, directory: &Path, store: ConversationStore) -> Arming {
        let Err(error) = self.watcher.watch(directory, store.recursive_mode()) else {
            return Arming::Armed;
        };
        if directory.is_dir() {
            eprintln!(
                "pade: could not watch the conversations in {}: {error}",
                directory.display()
            );
            return Arming::Failed;
        }
        let Some(ancestor) = directory.ancestors().skip(1).find(|folder| folder.is_dir()) else {
            return Arming::Waiting;
        };
        let is_new_ancestor = self.watched_ancestors.insert(ancestor.to_path_buf());
        if !is_new_ancestor {
            return Arming::Waiting;
        }
        if let Err(error) = self.watcher.watch(ancestor, RecursiveMode::NonRecursive) {
            eprintln!(
                "pade: could not wait for {} to appear: {error}",
                directory.display()
            );
        }
        Arming::Waiting
    }
}

/// How arming one store went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Arming {
    /// Its folder is watched.
    Armed,
    /// Its folder does not exist yet; a folder above it is watched instead.
    Waiting,
    /// Its folder exists but can't be watched; reported, and not retried.
    Failed,
}

/// Whether a changed path is, or is above, a store's folder - so a store that
/// was missing may have just appeared.
fn may_hold_store(path: &Path, stores: &[(PathBuf, ConversationStore)]) -> bool {
    stores
        .iter()
        .any(|(directory, _)| directory.starts_with(path))
}

/// What the watcher hands the announcing thread.
#[derive(Debug, Clone, PartialEq, Eq)]
enum WatchMessage {
    /// A change to announce, throttled.
    Changed(ChangeScope),
    /// Something changed at or above a store's folder: arm what now exists.
    StoreMayHaveAppeared,
}

/// Which projects a change concerns.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ChangeScope {
    /// One listed project, by the path its window asked about.
    Project(String),
    /// A store that names no project in its paths - every listed one re-reads.
    Every,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangedPayload {
    /// `None` for a change every listed project should re-read for.
    project: Option<String>,
}

impl From<ChangeScope> for ChangedPayload {
    fn from(scope: ChangeScope) -> Self {
        match scope {
            ChangeScope::Project(project) => Self {
                project: Some(project),
            },
            ChangeScope::Every => Self { project: None },
        }
    }
}

/// What one watched folder holds, so a changed path can be read correctly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConversationStore {
    /// Claude's `projects` folder: `<encoded project>/<id>.jsonl`.
    ClaudeProjects,
    /// Codex's `sessions` tree of dated folders of rollouts.
    CodexSessions,
    /// Codex's home, watched flat for `session_index.jsonl`.
    CodexHome,
    /// Copilot's session-state: `<id>/workspace.yaml`.
    CopilotSessions,
}

impl ConversationStore {
    fn recursive_mode(self) -> RecursiveMode {
        let is_codex_home = self == Self::CodexHome;
        if is_codex_home {
            RecursiveMode::NonRecursive
        } else {
            RecursiveMode::Recursive
        }
    }
}

/// Every folder to watch. Codex's `sessions` sits inside its home, so it comes
/// first: a path is read by the first store that holds it.
fn watched_stores() -> Vec<(PathBuf, ConversationStore)> {
    let codex = codex_home();
    [
        (
            claude_projects_directory(),
            ConversationStore::ClaudeProjects,
        ),
        (
            codex
                .as_ref()
                .map(|home| home.join(CODEX_SESSIONS_DIRECTORY)),
            ConversationStore::CodexSessions,
        ),
        (codex, ConversationStore::CodexHome),
        (copilot_session_root(), ConversationStore::CopilotSessions),
    ]
    .into_iter()
    .filter_map(|(directory, store)| Some((directory?, store)))
    .collect()
}

/// Which projects a changed path concerns - none when it is noise (a
/// subagent's transcript, Codex's logs or oneshot runs, Copilot's per-turn
/// event log). `session_cwd` reads where a Codex rollout's or a Copilot
/// workspace's session ran.
fn changed_scopes(
    path: &Path,
    stores: &[(PathBuf, ConversationStore)],
    listed: &HashSet<String>,
    session_cwd: impl Fn(&Path, ConversationStore) -> Option<String>,
) -> Vec<ChangeScope> {
    let Some((directory, store)) = stores
        .iter()
        .find(|(directory, _)| path.starts_with(directory))
    else {
        return Vec::new();
    };
    let Ok(relative) = path.strip_prefix(directory) else {
        return Vec::new();
    };
    let parts: Vec<&str> = relative.iter().filter_map(|part| part.to_str()).collect();
    let is_session_file = match store {
        ConversationStore::ClaudeProjects => return claude_scopes(&parts, listed),
        ConversationStore::CodexHome if parts == [CODEX_SESSION_INDEX] => {
            return vec![ChangeScope::Every];
        }
        ConversationStore::CopilotSessions if parts.len() == 1 => {
            return vec![ChangeScope::Every];
        }
        ConversationStore::CodexHome => false,
        ConversationStore::CodexSessions => has_extension(path, ROLLOUT_EXTENSION),
        ConversationStore::CopilotSessions => parts.get(1) == Some(&COPILOT_WORKSPACE_FILE),
    };
    if !is_session_file {
        return Vec::new();
    }

    session_scopes(path, session_cwd(path, *store), listed)
}

/// The listed projects a session ran in. A session file that can't say is a
/// oneshot or one still being written - its next write says again - unless it
/// is gone, which every listed project re-reads for.
fn session_scopes(path: &Path, cwd: Option<String>, listed: &HashSet<String>) -> Vec<ChangeScope> {
    let Some(cwd) = cwd else {
        return if path.exists() {
            Vec::new()
        } else {
            vec![ChangeScope::Every]
        };
    };
    listed
        .iter()
        .filter(|project| same_path(project, &cwd))
        .map(|project| ChangeScope::Project(project.clone()))
        .collect()
}

/// Where a changed Codex rollout's or Copilot workspace's session ran.
fn session_cwd(path: &Path, store: ConversationStore) -> Option<String> {
    let is_codex_store = store == ConversationStore::CodexSessions;
    if is_codex_store {
        codex_rollout_cwd(path)
    } else {
        copilot_workspace_cwd(path)
    }
}

/// A project folder appearing or going, or a transcript directly inside it,
/// speaks for every listed project that encodes to that folder's name.
fn claude_scopes(parts: &[&str], listed: &HashSet<String>) -> Vec<ChangeScope> {
    let folder = match parts {
        [folder] => folder,
        [folder, transcript] if has_extension(Path::new(transcript), TRANSCRIPT_EXTENSION) => {
            folder
        }
        _ => return Vec::new(),
    };
    listed
        .iter()
        .filter(|project| encode_project(project) == *folder)
        .map(|project| ChangeScope::Project(project.clone()))
        .collect()
}

fn has_extension(path: &Path, extension: &str) -> bool {
    path.extension().is_some_and(|found| found == extension)
}

/// When a change may be announced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Emission {
    Now,
    Deadline(Instant),
}

/// The throttle rule: at once unless the last announcement for the same scope
/// was under `EMISSION_INTERVAL` ago, else once that interval has passed.
fn next_emission(last_emitted: Option<Instant>, now: Instant) -> Emission {
    match last_emitted {
        Some(last) if now < last + EMISSION_INTERVAL => {
            Emission::Deadline(last + EMISSION_INTERVAL)
        }
        _ => Emission::Now,
    }
}

/// The throttle's state per scope: when each was last announced, and which
/// are waiting for their interval to pass.
#[derive(Debug, Default)]
struct Throttle {
    last_emitted: HashMap<ChangeScope, Instant>,
    pending: HashMap<ChangeScope, Instant>,
}

impl Throttle {
    /// Note a change; `Some` when it should be announced right away.
    fn note(&mut self, scope: ChangeScope, now: Instant) -> Option<ChangeScope> {
        if self.pending.contains_key(&scope) {
            return None;
        }
        match next_emission(self.last_emitted.get(&scope).copied(), now) {
            Emission::Now => {
                self.last_emitted.insert(scope.clone(), now);
                Some(scope)
            }
            Emission::Deadline(deadline) => {
                self.pending.insert(scope, deadline);
                None
            }
        }
    }

    /// The waiting scopes whose interval has passed, now announced - and the
    /// announcements old enough to no longer hold anything back are forgotten.
    fn due(&mut self, now: Instant) -> Vec<ChangeScope> {
        let due: Vec<ChangeScope> = self
            .pending
            .iter()
            .filter(|(_, deadline)| **deadline <= now)
            .map(|(scope, _)| scope.clone())
            .collect();
        for scope in &due {
            self.pending.remove(scope);
            self.last_emitted.insert(scope.clone(), now);
        }
        self.last_emitted
            .retain(|_, last| now < *last + EMISSION_INTERVAL);
        due
    }

    fn next_deadline(&self) -> Option<Instant> {
        self.pending.values().min().copied()
    }
}

/// The announcing thread: waits for a change or the next deadline, whichever
/// comes first, and emits what the throttle lets through.
fn announce_throttled(receiver: &Receiver<WatchMessage>, emitter: &AppHandle) {
    let mut throttle = Throttle::default();
    loop {
        let next_change = match throttle.next_deadline() {
            Some(deadline) => {
                receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            }
            None => receiver.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let now = Instant::now();
        let scope = match next_change {
            Ok(WatchMessage::Changed(scope)) => Some(scope),
            Ok(WatchMessage::StoreMayHaveAppeared) => {
                arm_waiting_stores(emitter).then_some(ChangeScope::Every)
            }
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        if let Some(scope) = scope.and_then(|scope| throttle.note(scope, now)) {
            announce(emitter, scope);
        }
        for scope in throttle.due(now) {
            announce(emitter, scope);
        }
    }
}

/// Arm the stores whose folder appeared; whether any did, so every listed
/// project re-reads what the new store already holds.
fn arm_waiting_stores(app: &AppHandle) -> bool {
    let Some(watch) = app.try_state::<ConversationWatch>() else {
        return false;
    };
    let mut watcher = watch.watcher.lock().unwrap_or_else(PoisonError::into_inner);
    watcher.arm_waiting()
}

fn announce(emitter: &AppHandle, scope: ChangeScope) {
    // Best-effort: a window that misses one still re-reads on its next change.
    let _ = emitter.emit(CHANGED_EVENT, ChangedPayload::from(scope));
}

#[cfg(test)]
mod tests;
