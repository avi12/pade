//! The IDE bridge: how an editor PADE opened a project in types a change
//! request into that project's live agent session, as if typed in PADE.
//!
//! When a window opens a project in an editor it publishes the project's agent
//! session: a discovery file (`discovery`) naming a named pipe, a token and the
//! session. An editor that reads it connects (`server`), and a valid submit is
//! handed to the window that owns the session, which types it with its usual
//! paste-then-Enter and answers (`answers`). The discovery file and the pipe
//! protocol (`protocol`) are consumed by the walkthrough extensions and frozen.
//!
//! Security: the token is 128 random bits per app process, written only into
//! the discovery files in the user's own data folder, never logged and never in
//! an event or error. Only sessions this process published are reachable, and a
//! submit can only type printable text.

mod answers;
mod discovery;
mod protocol;
mod server;

use crate::util::off_worker;
use crate::util::validated::{Identifier, PathText};
use crate::workspace::arguments::AgentId;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::{OnceCell, Semaphore};

use crate::terminal::pty_host::transport::{new_endpoint, EndpointPurpose, Listener};
use crate::workspace::ide::bridge::answers::{PendingAnswers, ANSWER_DEADLINE};
use crate::workspace::ide::bridge::discovery::{BridgeFile, PublishedSession};
use crate::workspace::ide::bridge::server::{
    serve_connection, Delivery, SessionRoute, FRAME_DEADLINE,
};

/// The event a window receives a submit for one of its sessions on.
const SUBMIT_EVENT: &str = "ide-bridge://submit";
/// Editors served at once; a further one waits for a slot.
const MAXIMUM_CONNECTIONS: usize = 4;
/// How many sessions a project published before its current one still take a
/// submit - an editor that has not re-read the file since.
const EARLIER_SESSIONS_KEPT: usize = 4;

/// A session a submit may go to, and the window that owns it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Target {
    session_id: String,
    /// PADE's conversation id of the session, which survives a restart that
    /// re-keys `session_id`.
    conversation_id: Option<String>,
    window: String,
}

/// One published project: its discovery file and where its submits go.
#[derive(Debug)]
struct Publication {
    file: PathBuf,
    current: Target,
    earlier: Vec<Target>,
}

/// The bridge's app-wide state, managed by Tauri.
pub(crate) struct IdeBridge {
    token: String,
    endpoint: OnceCell<String>,
    /// Keyed by the project's comparable path.
    publications: Mutex<HashMap<String, Publication>>,
    answers: PendingAnswers,
}

impl Default for IdeBridge {
    fn default() -> Self {
        Self {
            token: uuid::Uuid::new_v4().simple().to_string(),
            endpoint: OnceCell::new(),
            publications: Mutex::default(),
            answers: PendingAnswers::default(),
        }
    }
}

impl IdeBridge {
    fn publications(&self) -> MutexGuard<'_, HashMap<String, Publication>> {
        self.publications
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Where a submit for `session_id` goes, `None` when no published session
    /// (current or recent) has that id.
    fn target_of(&self, session_id: &str) -> Option<Target> {
        self.publications()
            .values()
            .flat_map(|publication| {
                std::iter::once(&publication.current).chain(&publication.earlier)
            })
            .find(|target| target.session_id == session_id)
            .cloned()
    }

    /// The pipe, listening from the first publish on.
    async fn endpoint(&self, app: &AppHandle) -> Result<String, String> {
        let endpoint = self
            .endpoint
            .get_or_try_init(|| async {
                let directory = discovery::bridge_directory().ok_or("no PADE data folder")?;
                std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
                let endpoint = new_endpoint(EndpointPurpose::IdeBridge, &directory);
                let listener = Listener::bind(&endpoint).map_err(|error| error.to_string())?;
                tauri::async_runtime::spawn(accept_editors(app.clone(), listener));
                Ok::<_, String>(endpoint)
            })
            .await?;
        Ok(endpoint.clone())
    }

    /// Record `target` as `project`'s session, keeping the sessions it
    /// published before for an editor that has not re-read the file.
    fn record(&self, project: &str, file: PathBuf, target: Target) {
        let key = crate::util::comparable_path(project);
        let mut publications = self.publications();
        let earlier = publications.remove(&key).map_or_default(|previous| {
            std::iter::once(previous.current)
                .chain(previous.earlier)
                .filter(|earlier| earlier.session_id != target.session_id)
                .take(EARLIER_SESSIONS_KEPT)
                .collect()
        });
        publications.insert(
            key,
            Publication {
                file,
                current: target,
                earlier,
            },
        );
    }

    /// Withdraw every publication `is_withdrawn` picks, deleting their files.
    fn withdraw_where(&self, is_withdrawn: impl Fn(&str, &Publication) -> bool) {
        let withdrawn: Vec<PathBuf> = {
            let mut publications = self.publications();
            let keys: Vec<String> = publications
                .iter()
                .filter(|(key, publication)| is_withdrawn(key, publication))
                .map(|(key, _)| key.clone())
                .collect();
            keys.iter()
                .filter_map(|key| publications.remove(key))
                .map(|publication| publication.file)
                .collect()
        };
        for file in withdrawn {
            discovery::remove_if_owned(&file, std::process::id());
        }
    }
}

/// Submits routed to the window that published their session.
struct WindowRoute<'a> {
    app: &'a AppHandle,
    bridge: &'a IdeBridge,
}

/// What a window receives to type.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SubmitEvent {
    request_id: u64,
    session_id: String,
    conversation_id: Option<String>,
    text: String,
}

impl SessionRoute for WindowRoute<'_> {
    async fn deliver(&self, session_id: &str, text: String) -> Delivery {
        let Some(target) = self.bridge.target_of(session_id) else {
            return Delivery::SessionGone;
        };
        let is_window_open = self.app.get_webview_window(&target.window).is_some();
        if !is_window_open {
            return Delivery::SessionGone;
        }
        self.bridge
            .answers
            .await_answer(ANSWER_DEADLINE, |request_id| {
                let submit = SubmitEvent {
                    request_id,
                    session_id: session_id.to_string(),
                    conversation_id: target.conversation_id.clone(),
                    text,
                };
                self.app
                    .emit_to(target.window.as_str(), SUBMIT_EVENT, submit)
                    .is_ok()
            })
            .await
    }
}

/// Accept editors for the app's lifetime, serving up to
/// [`MAXIMUM_CONNECTIONS`] at once.
async fn accept_editors(app: AppHandle, mut listener: Listener) {
    let slots = Arc::new(Semaphore::new(MAXIMUM_CONNECTIONS));
    loop {
        let Ok(slot) = Arc::clone(&slots).acquire_owned().await else {
            return;
        };
        let stream = match listener.accept().await {
            Ok(stream) => stream,
            Err(error) => {
                eprintln!("[ide-bridge] stopped accepting editors: {error}");
                return;
            }
        };
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let bridge = app.state::<IdeBridge>();
            let route = WindowRoute {
                app: &app,
                bridge: bridge.inner(),
            };
            let served = serve_connection(stream, &bridge.token, &route, FRAME_DEADLINE).await;
            if let Err(error) = served {
                eprintln!("[ide-bridge] an editor connection failed: {error}");
            }
            drop(slot);
        });
    }
}

/// The session a window publishes for a project.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionToPublish {
    id: Identifier,
    agent: AgentId,
    /// PADE's conversation id of the session, when it has one.
    conversation_id: Option<Identifier>,
}

/// The number a submit was handed to its window under.
#[derive(Deserialize, Clone, Copy)]
#[serde(transparent)]
pub(crate) struct SubmitRequestId(u64);

/// Manage the bridge and clear what a crashed PADE left behind.
pub(crate) fn init(app: &AppHandle) {
    app.manage(IdeBridge::default());
    tauri::async_runtime::spawn_blocking(sweep_stale_files);
}

/// Delete the discovery files whose PADE is gone. This process has written
/// none yet, so a file naming its id is from an earlier process that had it.
fn sweep_stale_files() {
    let Some(directory) = discovery::bridge_directory() else {
        return;
    };
    let Some(live) = crate::terminal::process_tree::live_pade_process_ids() else {
        return;
    };
    let own = std::process::id();
    discovery::sweep(&directory, |process_id| {
        process_id != own && live.contains(&process_id)
    });
}

/// Withdraw every project `window` published - it closed.
pub(crate) fn window_closed(app: &AppHandle, window: &str) {
    let Some(bridge) = app.try_state::<IdeBridge>() else {
        return;
    };
    bridge.withdraw_where(|_, publication| publication.current.window == window);
}

/// Withdraw everything this process published - it is exiting.
pub(crate) fn withdraw_all(app: &AppHandle) {
    let Some(bridge) = app.try_state::<IdeBridge>() else {
        return;
    };
    bridge.withdraw_where(|_, _| true);
}

/// Publish `session` as `project`'s target for change requests from an
/// editor, writing the project's discovery file; the pipe starts listening on
/// the first publish.
#[tauri::command]
pub(crate) async fn ide_bridge_publish(
    app: AppHandle,
    window: WebviewWindow,
    project: PathText,
    session: SessionToPublish,
) -> Result<(), String> {
    let project = String::from(project);
    let session_id = String::from(session.id);
    let agent = String::from(session.agent);
    let conversation_id = session.conversation_id.map(String::from);
    let endpoint = app.state::<IdeBridge>().endpoint(&app).await?;
    off_worker(move || {
        let bridge = app.state::<IdeBridge>();
        let directory = discovery::bridge_directory().ok_or("no PADE data folder")?;
        let file = discovery::file_for(&directory, &project);
        let resumable = conversation_id.as_deref().and_then(|conversation_id| {
            crate::agents::running_model::resumable_conversation_id(&agent, conversation_id)
        });
        let contents = BridgeFile {
            protocol_version: protocol::PROTOCOL_VERSION,
            project_root: project.clone(),
            endpoint,
            token: bridge.token.clone(),
            process_id: std::process::id(),
            session: PublishedSession {
                id: session_id.clone(),
                agent,
                conversation_id: resumable,
            },
            updated_at: crate::util::now_milliseconds(),
        };
        discovery::write(&file, &contents).map_err(|error| error.to_string())?;
        bridge.record(
            &project,
            file,
            Target {
                session_id,
                conversation_id,
                window: window.label().to_string(),
            },
        );
        Ok(())
    })
    .await
}

/// Withdraw `project`'s publication while `session_id` is still its session,
/// deleting its discovery file.
#[tauri::command]
pub(crate) async fn ide_bridge_withdraw(
    app: AppHandle,
    project: PathText,
    session_id: Identifier,
) -> Result<(), String> {
    let project_key = crate::util::comparable_path(project.as_str());
    off_worker(move || {
        app.state::<IdeBridge>().withdraw_where(|key, publication| {
            key == project_key && publication.current.session_id == session_id.as_str()
        });
        Ok(())
    })
    .await
}

/// A window's answer to the submit it received as `request_id`.
#[tauri::command]
pub(crate) fn ide_bridge_answer(app: AppHandle, request_id: SubmitRequestId, outcome: Delivery) {
    app.state::<IdeBridge>()
        .answers
        .answer(request_id.0, outcome);
}
