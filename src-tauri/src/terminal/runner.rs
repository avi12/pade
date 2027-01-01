//! Task-runner dock: headless command execution with captured output.
//!
//! Unlike the PTY host (which runs interactive agents in a real pseudo-terminal),
//! a runner is fire-and-forget output capture - dev servers, build scripts, test
//! watchers. It runs the command through the platform shell with stdout and
//! stderr piped *separately*, streaming each line to the frontend tagged with the
//! runner id and which stream it came from. There is no PTY, but a child still
//! writes its own ANSI/SGR colour codes into the pipe (a dev server's coloured
//! banner) - the pipe strips nothing, so the frontend renders those colours
//! (`lib/ansi` → the shared terminal palette) rather than showing raw escapes.
//!
//! Multi-runner: each task runs under a caller-chosen id so several can run at
//! once (a dev server plus a test watcher, say). Events carry the id so the right
//! dock row receives them.

mod lines;
mod registry;

use crate::util::off_worker;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Child, Stdio};
use std::sync::mpsc::{self, Receiver};

use lines::CappedLines;
use registry::{is_superseded, retire, take_owned, RunnerIdentity};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::terminal::requests::CommandLine;
use crate::util::validated::{Identifier, OptionalText};
use crate::util::{now_milliseconds, owner_access, shell_command, OwnerAccess};

const MAXIMUM_RUNNERS_PER_WINDOW: usize = 32;
/// How often the exit-waiter polls its child, releasing the child lock in
/// between so `runner_stop` can always reach it.
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(100);
/// How long a batch of output lines stays open after its first line - about one
/// frame, so streaming output still reads as live.
const BATCH_WINDOW: Duration = Duration::from_millis(16);
/// The most lines one `runner://data` event carries; a longer burst is split, so
/// rendering one batch never holds a frame for long.
const MAXIMUM_BATCH_LINES: usize = 250;
/// How many lines may wait between a pipe and the frontend; past it the reader
/// blocks, so a child that outpaces the webview is slowed instead of buffered.
const PENDING_LINES: usize = 4096;

/// The events carrying a runner's output lines and its exit. These names are
/// the frontend contract (`src/lib/bridge.ts`) - the two sides must agree.
const RUNNER_DATA_EVENT: &str = "runner://data";
const RUNNER_EXIT_EVENT: &str = "runner://exit";

const FOREIGN_RUNNER_ERROR: &str = "runner belongs to another window";

/// Runners from every window share one map, so a runner is keyed by its owning
/// window and its id together - two windows may reuse an id.
fn registry_key(owner: &str, id: &str) -> String {
    format!("{owner}\0{id}")
}

struct RunnerAccessRequest<'a> {
    state: &'a RunnerState,
    owner: &'a str,
    registry_id: &'a str,
}

fn runner_start_access(
    RunnerAccessRequest {
        state,
        owner,
        registry_id,
    }: RunnerAccessRequest<'_>,
) -> Result<OwnerAccess, String> {
    let runners = state.0.lock().map_err(|error| error.to_string())?;
    let access = owner_access(
        runners.get(registry_id).map(|runner| runner.owner.as_str()),
        owner,
    );
    let owner_runner_count = runners
        .values()
        .filter(|runner| runner.owner == owner)
        .count();
    let is_window_at_runner_limit =
        access == OwnerAccess::Vacant && owner_runner_count >= MAXIMUM_RUNNERS_PER_WINDOW;
    if is_window_at_runner_limit {
        return Err("this window has reached its runner limit".into());
    }
    Ok(access)
}

/// All live runners, keyed by task id.
pub(crate) struct RunnerState(pub Mutex<HashMap<String, Runner>>);

/// A live runner: the spawned child (shared so the exit-waiter thread can reap it
/// while `runner_stop` can still kill it) plus its metadata.
pub(crate) struct Runner {
    /// The window allowed to inspect and stop this runner.
    owner: String,
    /// The child process, shared with its exit-waiter thread. `runner_stop` locks
    /// it to `kill()`; the waiter locks it to `wait()`.
    child: Arc<Mutex<Child>>,
    info: RunnerInfo,
}

/// Metadata describing a runner, surfaced to the UI (dock rows, restart, etc.).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunnerInfo {
    id: String,
    command: String,
    cwd: Option<String>,
    /// Unix epoch milliseconds when the task was spawned.
    started_at: u64,
}

/// Which pipe a captured line came from. Mirrors the frontend's
/// `z.enum(["stdout", "stderr"])` - one authoritative home for the two names.
#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum RunnerStream {
    Stdout,
    Stderr,
}

/// A batch of captured lines from one of a runner's streams.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RunnerData<'a> {
    /// Borrowed, so a batch is emitted without copying the runner id or the
    /// text the reader already holds.
    id: &'a str,
    lines: Vec<&'a str>,
    /// Which stream the lines came from.
    stream: RunnerStream,
}

/// Emitted once when a runner's process exits.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RunnerExit {
    id: String,
    /// The process exit code, or `None` if it was terminated by a signal.
    code: Option<i32>,
}

/// Arguments for [`pump_stream`], bundled so the reader thread takes one param.
struct PumpRequest<R: BufRead> {
    app: AppHandle,
    owner: String,
    id: String,
    identity: RunnerIdentity,
    stream: RunnerStream,
    reader: R,
}

/// Whether a runner's thread may still speak for its id: true until a newer
/// runner has taken the id over (a stopped runner may still finish its output).
fn is_still_current(app: &AppHandle, identity: &RunnerIdentity) -> bool {
    let state = app.state::<RunnerState>();
    state
        .0
        .lock()
        .is_ok_and(|runners| !is_superseded(&runners, identity))
}

/// The frame a terminal would leave on a line after in-place `\r` redraws: the
/// text following the last carriage return (the whole line when there is none). A
/// build tool draws its progress bar by rewriting one line with `\r` (`Building
/// 417/462\rBuilding 418/462\r…`), so a single `\n`-terminated line can carry
/// hundreds of frames; this pane is not a terminal, so it keeps only the last -
/// what a terminal would show - instead of the `\r`-joined blob that renders as a
/// tiled wall of frames.
fn last_carriage_frame(line: &str) -> &str {
    line.rsplit('\r').next().unwrap_or(line)
}

/// Collect the lines that follow `first` within one batch window (or up to the
/// batch cap), so a burst - a type checker printing thousands of errors at once -
/// reaches the frontend as a few events rather than one per line, each of which
/// would cost the webview a dispatch and a re-render.
fn collect_batch(first: String, receiver: &Receiver<String>) -> Vec<String> {
    let deadline = Instant::now() + BATCH_WINDOW;
    let mut batch = vec![first];
    loop {
        let is_batch_open = batch.len() < MAXIMUM_BATCH_LINES;
        if !is_batch_open {
            break;
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        let Ok(line) = receiver.recv_timeout(remaining) else {
            break;
        };
        batch.push(line);
    }
    batch
}

/// Pump one piped stream to the frontend in batches of lines, tagged with the
/// runner id and stream name. A reader thread feeds the lines through a channel so
/// the batch window can close on time even while the pipe is quiet. Emit errors
/// are swallowed so a closed frontend never panics the pump.
fn pump_stream<R: BufRead + Send + 'static>(
    PumpRequest {
        app,
        owner,
        id,
        identity,
        stream,
        reader,
    }: PumpRequest<R>,
) {
    let (sender, receiver) = mpsc::sync_channel(PENDING_LINES);
    std::thread::spawn(move || {
        for line in CappedLines::new(reader) {
            let Ok(line) = line else { break };
            if sender.send(line).is_err() {
                break;
            }
        }
    });

    while let Ok(first) = receiver.recv() {
        let batch = collect_batch(first, &receiver);
        if !is_still_current(&app, &identity) {
            continue;
        }
        let _ = app.emit_to(
            &owner,
            RUNNER_DATA_EVENT,
            RunnerData {
                id: &id,
                lines: batch.iter().map(|line| last_carriage_frame(line)).collect(),
                stream,
            },
        );
    }
}

/// Start a task: spawn `command` through the platform shell in `cwd` (defaulting
/// to the current directory), capturing stdout and stderr as separate `runner://data`
/// line streams and emitting `runner://exit` with the exit code when it ends.
///
/// Idempotent: if a runner with `id` is already live, returns `Ok(())` without
/// spawning a second one (mirrors `pty_spawn`).
// `async`: spawning a process is blocking OS work - a synchronous command runs
// it on the MAIN thread, stalling the message pump.
#[tauri::command]
pub(crate) async fn runner_start(
    app: AppHandle,
    window: WebviewWindow,
    id: Identifier,
    command: CommandLine,
    cwd: Option<OptionalText>,
) -> Result<(), String> {
    let owner = window.label().to_string();
    let id = String::from(id);
    let command = String::from(command);
    let cwd = cwd.map(String::from);
    let registry_id = registry_key(&owner, &id);
    off_worker(move || {
        let state = app.state::<RunnerState>();
        match runner_start_access(RunnerAccessRequest {
            state: &state,
            owner: &owner,
            registry_id: &registry_id,
        })? {
            OwnerAccess::Owned => return Ok(()),
            OwnerAccess::Foreign => return Err(FOREIGN_RUNNER_ERROR.into()),
            OwnerAccess::Vacant => {}
        }

        let mut process = shell_command(&command);
        process.stdout(Stdio::piped()).stderr(Stdio::piped());
        let directory = cwd
            .clone()
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::current_dir().ok());
        if let Some(directory) = directory {
            process.current_dir(directory);
        }

        let mut child = process.spawn().map_err(|error| error.to_string())?;
        let stdout = child.stdout.take().ok_or("failed to capture stdout")?;
        let stderr = child.stderr.take().ok_or("failed to capture stderr")?;
        let child = Arc::new(Mutex::new(child));

        let info = RunnerInfo {
            id: id.clone(),
            command,
            cwd,
            started_at: now_milliseconds(),
        };
        let access = {
            let mut runners = state.0.lock().map_err(|error| error.to_string())?;
            let access = owner_access(
                runners
                    .get(&registry_id)
                    .map(|runner| runner.owner.as_str()),
                &owner,
            );
            let is_vacant = access == OwnerAccess::Vacant;
            if is_vacant {
                let runner = Runner {
                    owner: owner.clone(),
                    child: Arc::clone(&child),
                    info,
                };
                runners.insert(registry_id.clone(), runner);
            }
            access
        };

        let identity = RunnerIdentity {
            registry_id,
            child: Arc::clone(&child),
        };
        let is_inserted = access == OwnerAccess::Vacant;
        if is_inserted {
            let watched = WatchedRunner {
                app: &app,
                owner: &owner,
                id: &id,
                identity: &identity,
            };
            watched.spawn_pump(RunnerStream::Stdout, BufReader::new(stdout));
            watched.spawn_pump(RunnerStream::Stderr, BufReader::new(stderr));
            spawn_exit_waiter(app.clone(), owner, id, identity);
            return Ok(());
        }

        // A concurrent start won the race: stop this duplicate outside the lock.
        // It never had pumps or a waiter, so it cannot speak for the winner's id.
        if let Ok(mut duplicate) = child.lock() {
            stop_process_tree(&mut duplicate);
        }
        let is_foreign = access == OwnerAccess::Foreign;
        if is_foreign {
            return Err(FOREIGN_RUNNER_ERROR.into());
        }
        Ok(())
    })
    .await
}

/// A runner that won its map slot, borrowed while its threads are started.
struct WatchedRunner<'a> {
    app: &'a AppHandle,
    owner: &'a str,
    id: &'a str,
    identity: &'a RunnerIdentity,
}

impl WatchedRunner<'_> {
    fn spawn_pump<R: BufRead + Send + 'static>(&self, stream: RunnerStream, reader: R) {
        let pump = PumpRequest {
            app: self.app.clone(),
            owner: self.owner.to_owned(),
            id: self.id.to_owned(),
            identity: self.identity.clone(),
            stream,
            reader,
        };
        std::thread::spawn(move || pump_stream(pump));
    }
}

/// Wait for a runner's process to exit, retire its map entry and emit its
/// code. Polling, rather than a blocking `wait`, avoids holding the child lock
/// while the process runs. The exit is announced only while no newer runner
/// holds the id, so a restart never sees the old process's exit.
fn spawn_exit_waiter(app: AppHandle, owner: String, id: String, identity: RunnerIdentity) {
    std::thread::spawn(move || {
        let code = loop {
            let poll = identity.child.lock().map(|mut child| child.try_wait());
            match poll {
                // Exited: report the code (`None` if killed by a signal).
                Ok(Ok(Some(status))) => break status.code(),
                // Still running - release the lock and poll again shortly.
                Ok(Ok(None)) => std::thread::sleep(EXIT_POLL_INTERVAL),
                // A wait error or a poisoned lock: stop waiting, report unknown code.
                Ok(Err(_)) | Err(_) => break None,
            }
        };
        let state = app.state::<RunnerState>();
        let Ok(mut runners) = state.0.lock() else {
            return;
        };
        if !retire(&mut runners, &identity) {
            return;
        }
        // Emitted while the map is still locked, so a restart of this id cannot
        // start and announce itself between the check and this exit.
        let _ = app.emit_to(&owner, RUNNER_EXIT_EVENT, RunnerExit { id, code });
    });
}

/// Stop a task's whole process tree. Dropping a `std::process::Child` does *not*
/// terminate it, and on Windows killing only `cmd /C` leaves children such as a
/// Vite `node` process alive in the workspace the user has just left.
fn stop_process_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let process_id = child.id().to_string();
        // `/T` includes descendants and `/F` handles a runner that does not
        // cooperate with a graceful terminate. `util::command` keeps taskkill
        // itself from flashing a console window in the GUI app.
        let _ = crate::util::command("taskkill")
            .args(["/PID", process_id.as_str(), "/T", "/F"])
            .status();
    }

    #[cfg(not(windows))]
    {
        let _ = child.kill();
    }
}

/// Stop a task and drop it from the map.
// `async`, and the registry lock is released before the process-tree kill (a
// blocking `taskkill` wait on Windows) - only the removed runner's own child
// lock is held while it dies, so other runners stay reachable meanwhile.
#[tauri::command]
pub(crate) async fn runner_stop(
    window: WebviewWindow,
    state: State<'_, RunnerState>,
    id: Identifier,
) -> Result<(), String> {
    let registry_id = registry_key(window.label(), id.as_str());
    let removed = {
        let mut runners = state.0.lock().map_err(|error| error.to_string())?;
        let is_foreign_owner = owner_access(
            runners
                .get(&registry_id)
                .map(|runner| runner.owner.as_str()),
            window.label(),
        ) == OwnerAccess::Foreign;
        if is_foreign_owner {
            return Err(FOREIGN_RUNNER_ERROR.into());
        }
        runners.remove(&registry_id)
    };
    let Some(runner) = removed else {
        return Ok(());
    };
    off_worker(move || {
        if let Ok(mut child) = runner.child.lock() {
            stop_process_tree(&mut child);
        }
        Ok(())
    })
    .await
}

/// List every live runner's metadata (id, command, cwd, start time) for the dock.
#[tauri::command]
pub(crate) fn runner_list(
    window: WebviewWindow,
    state: State<RunnerState>,
) -> Result<Vec<RunnerInfo>, String> {
    let runners = state.0.lock().map_err(|error| error.to_string())?;
    Ok(runners
        .values()
        .filter(|runner| runner.owner == window.label())
        .map(|runner| runner.info.clone())
        .collect())
}

/// Stop the process trees of runners taken out of the map, each on its own
/// thread since `taskkill` blocks, and wait for all of them.
fn stop_all(runners: Vec<Runner>) {
    std::thread::scope(|scope| {
        for runner in &runners {
            scope.spawn(|| {
                if let Ok(mut child) = runner.child.lock() {
                    stop_process_tree(&mut child);
                }
            });
        }
    });
}

/// A window closed for good: stop every runner it owned, so no dev server keeps
/// running where no window can reach it. The kill runs off the calling (main)
/// thread.
pub(crate) fn kill_owned(app: &AppHandle, owner: &str) {
    let state = app.state::<RunnerState>();
    let taken = match state.0.lock() {
        Ok(mut runners) => take_owned(&mut runners, owner),
        Err(_) => return,
    };
    if taken.is_empty() {
        return;
    }
    std::thread::spawn(move || stop_all(taken));
}

/// The app is exiting: stop every runner's process tree before it goes.
pub(crate) fn kill_all(app: &AppHandle) {
    let Some(state) = app.try_state::<RunnerState>() else {
        return;
    };
    let taken: Vec<Runner> = match state.0.lock() {
        Ok(mut runners) => runners.drain().map(|(_, runner)| runner).collect(),
        Err(_) => return,
    };
    stop_all(taken);
}

pub(crate) fn init(app: &AppHandle) {
    app.manage(RunnerState(Mutex::new(HashMap::new())));
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use crate::terminal::runner::{
        collect_batch, last_carriage_frame, RunnerData, RunnerStream, MAXIMUM_BATCH_LINES,
    };

    const LAST_LINE: u64 = 3;

    /// The `runner://data` payload is the frontend contract; borrowing its
    /// fields must not change the wire shape.
    #[test]
    fn a_runner_batch_serializes_as_id_lines_and_stream() {
        let batch = RunnerData {
            id: "dev",
            lines: vec!["ready", "listening"],
            stream: RunnerStream::Stderr,
        };
        assert_eq!(
            serde_json::to_value(&batch).expect("serializable"),
            serde_json::json!({ "id": "dev", "lines": ["ready", "listening"], "stream": "stderr" })
        );
    }

    #[test]
    fn a_burst_arrives_as_one_batch_in_order() {
        let (sender, receiver) = mpsc::channel();
        for i_line in 1..=LAST_LINE {
            sender.send(format!("line {i_line}")).expect("open channel");
        }
        assert_eq!(
            collect_batch("line 0".into(), &receiver),
            ["line 0", "line 1", "line 2", "line 3"]
        );
    }

    #[test]
    fn a_burst_past_the_cap_is_split() {
        let (sender, receiver) = mpsc::channel();
        for _ in 0..MAXIMUM_BATCH_LINES {
            sender.send(String::new()).expect("open channel");
        }
        assert_eq!(
            collect_batch(String::new(), &receiver).len(),
            MAXIMUM_BATCH_LINES
        );
        assert!(receiver.try_recv().is_ok());
    }

    #[test]
    fn keeps_the_last_frame_of_a_carriage_return_progress_line() {
        assert_eq!(
            last_carriage_frame("Building 417/462\rBuilding 418/462\rBuilding 419/462"),
            "Building 419/462"
        );
    }

    #[test]
    fn leaves_a_plain_line_untouched() {
        assert_eq!(
            last_carriage_frame("Compiling tauri v2.6.3"),
            "Compiling tauri v2.6.3"
        );
        assert_eq!(last_carriage_frame(""), "");
    }
}
