//! The PTY host process: owns the session engine and serves one attached app
//! over the local transport. It outlives the app - a rebuild or a crash of
//! `pade.exe` leaves every agent running here - and ends itself only when it
//! has been idle (no sessions, no app) for a while, or when an app retires it.

mod dispatch;
mod events;
mod log;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, Notify};

use crate::terminal::session::output::SessionEvents;
use crate::terminal::session::registry::SessionRegistry;

use self::dispatch::{answer, answer_in_order};
use self::events::HostEvents;
use self::log::HostLog;
use crate::terminal::pty_host::discovery::{
    executable_fingerprint, fingerprint_of_copy, read_state, remove_state_if_owned, write_state,
    HostPaths, HostState,
};
use crate::terminal::pty_host::protocol::{
    append_frame, is_same_token, read_frame, write_frame, Greeting, HostMessage, Opening,
    RequestFrame, PROTOCOL_VERSION,
};
use crate::terminal::pty_host::transport::{self, Listener, ServerStream};

/// Most bytes one write to the app carries: output arriving in a burst shares a
/// write (and its flush), a long backlog still goes out in bounded pieces.
const OUTBOUND_BATCH_BYTES: usize = 64 * 1024;

/// How long a fresh connection has to say who it is.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the host lingers with no sessions and no app before exiting - long
/// enough to bridge an app restart, short enough not to linger after a quit.
const IDLE_EXIT_AFTER: Duration = Duration::from_secs(60);
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(5);
/// Messages queued for the app before a session's output pump waits. Bounded,
/// so an app that stops reading slows the agents down instead of growing the
/// host without limit.
const OUTBOUND_CAPACITY: usize = 1024;
/// Requests queued for the in-order worker before the reader waits.
const ORDERED_CAPACITY: usize = 256;
/// How long the runtime may take to wind down its tasks on exit.
const RUNTIME_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

/// Run the host for the instance folder `instance_directory` until it retires
/// or idles out. Called from `run()` before anything of the app starts.
pub(crate) fn run(instance_directory: PathBuf) {
    let paths = HostPaths::from_instance_directory(instance_directory);
    if let Err(error) = std::fs::create_dir_all(paths.instance_directory()) {
        eprintln!(
            "[pty-host] cannot create {}: {error}",
            paths.instance_directory().display()
        );
        return;
    }
    let log = Arc::new(HostLog::start(paths.log_file()));
    // Never hold a project folder as the working directory: that alone locks it
    // against being moved or deleted on Windows.
    if let Err(error) = std::env::set_current_dir(paths.instance_directory()) {
        log.write(&format!("could not leave the launch directory: {error}"));
    }

    #[cfg(windows)]
    let job = process_job::KillOnCloseJob::adopt_current_process()
        .inspect_err(|error| {
            log.write(&format!(
                "no kill-on-close job ({error}); agents would outlive a crash"
            ));
        })
        .ok();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build();
    match runtime {
        Ok(runtime) => {
            runtime.block_on(serve(&paths, &log));
            runtime.shutdown_timeout(RUNTIME_SHUTDOWN_TIMEOUT);
        }
        Err(error) => log.write(&format!("no async runtime: {error}")),
    }

    // A deliberate exit: the sessions are already ended, and whatever an agent
    // launched to outlive it must not be killed with the job on the way out.
    #[cfg(windows)]
    if let Some(job) = &job {
        if let Err(error) = job.release() {
            log.write(&format!("could not release the job: {error}"));
        }
    }
    remove_state_if_owned(&paths.state_file(), std::process::id());
    log.write("exited");
}

/// Everything one running host shares between its connections.
struct Host {
    registry: Arc<SessionRegistry>,
    events: Arc<HostEvents>,
    token: String,
    executable_fingerprint: String,
    /// The connection currently attached as the app, if any. One at a time: two
    /// apps sharing a host would share window labels, and so each other's agents.
    attached: Mutex<Option<u64>>,
    shutdown: Notify,
    log: Arc<HostLog>,
}

impl Host {
    fn try_attach(&self, connection: u64) -> bool {
        let Ok(mut attached) = self.attached.lock() else {
            return false;
        };
        if attached.is_some() {
            return false;
        }
        *attached = Some(connection);
        true
    }

    fn detach(&self, connection: u64) {
        if let Ok(mut attached) = self.attached.lock() {
            let is_attached_connection = *attached == Some(connection);
            if is_attached_connection {
                *attached = None;
            }
        }
    }

    fn is_attached(&self) -> bool {
        self.attached
            .lock()
            .map_or(true, |attached| attached.is_some())
    }
}

async fn serve(paths: &HostPaths, log: &Arc<HostLog>) {
    let state_file = paths.state_file();
    if let Some(existing) = read_state(&state_file) {
        let is_other_host_alive = transport::connect(&existing.endpoint).await.is_ok();
        if is_other_host_alive {
            log.write("another host already serves this instance; exiting");
            return;
        }
    }

    let endpoint = transport::new_endpoint(
        transport::EndpointPurpose::PtyHost,
        paths.instance_directory(),
    );
    let listener = match Listener::bind(&endpoint) {
        Ok(listener) => listener,
        Err(error) => {
            log.write(&format!("cannot listen on {endpoint}: {error}"));
            return;
        }
    };
    let events = Arc::new(HostEvents::default());
    let session_events: Arc<dyn SessionEvents> = events.clone();
    let host = Arc::new(Host {
        registry: SessionRegistry::new(session_events),
        events,
        token: uuid::Uuid::new_v4().simple().to_string(),
        executable_fingerprint: own_fingerprint(),
        attached: Mutex::new(None),
        shutdown: Notify::new(),
        log: Arc::clone(log),
    });
    let state = HostState {
        protocol_version: PROTOCOL_VERSION,
        endpoint,
        token: host.token.clone(),
        process_id: std::process::id(),
        executable_fingerprint: host.executable_fingerprint.clone(),
    };
    if let Err(error) = write_state(&state_file, &state) {
        log.write(&format!("cannot publish {}: {error}", state_file.display()));
        return;
    }
    log.write(&format!("listening, protocol {PROTOCOL_VERSION}"));

    let accepting = tokio::spawn(accept_connections(listener, Arc::clone(&host)));
    let watching = tokio::spawn(exit_when_idle(Arc::clone(&host)));
    host.shutdown.notified().await;
    accepting.abort();
    watching.abort();
}

/// The build this host runs: named by its copy's file name, or measured when
/// the host runs from an executable that is not a copy (a test).
fn own_fingerprint() -> String {
    let Ok(executable) = std::env::current_exe() else {
        return String::new();
    };
    fingerprint_of_copy(&executable)
        .or_else(|| executable_fingerprint(&executable).ok())
        .unwrap_or_default()
}

async fn accept_connections(mut listener: Listener, host: Arc<Host>) {
    let next_connection = AtomicU64::new(1);
    loop {
        match listener.accept().await {
            Ok(stream) => {
                let connection = next_connection.fetch_add(1, Ordering::Relaxed);
                tokio::spawn(serve_connection(Arc::clone(&host), stream, connection));
            }
            Err(error) => {
                host.log.write(&format!("accept failed: {error}"));
                host.shutdown.notify_one();
                return;
            }
        }
    }
}

async fn exit_when_idle(host: Arc<Host>) {
    let mut quiet_since: Option<Instant> = None;
    loop {
        tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
        let is_idle = !host.is_attached() && host.registry.count() == 0;
        if !is_idle {
            quiet_since = None;
            continue;
        }
        let since = *quiet_since.get_or_insert_with(Instant::now);
        let is_idle_too_long = since.elapsed() >= IDLE_EXIT_AFTER;
        if is_idle_too_long {
            host.log.write("idle with no app attached; exiting");
            host.shutdown.notify_one();
            return;
        }
    }
}

async fn serve_connection(host: Arc<Host>, stream: ServerStream, connection: u64) {
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);
    let mut buffer = Vec::new();
    let opening = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        read_frame::<_, Opening>(&mut reader, &mut buffer),
    )
    .await;
    let Ok(Ok(Some(opening))) = opening else {
        return;
    };

    match opening {
        Opening::Hello {
            protocol_version,
            token,
        } => {
            if !is_same_token(&token, &host.token) {
                host.log.write("refused a connection with a wrong token");
                return;
            }
            let is_protocol_mismatch = protocol_version != PROTOCOL_VERSION;
            if is_protocol_mismatch {
                let mismatch = Greeting::VersionMismatch {
                    protocol_version: PROTOCOL_VERSION,
                };
                // The peer is leaving either way; nothing to do if it already left.
                let _ = write_frame(&mut writer, &mismatch).await;
                return;
            }
            if !host.try_attach(connection) {
                let _ = write_frame(&mut writer, &Greeting::Busy).await;
                return;
            }
            let welcome = Greeting::Welcome {
                protocol_version: PROTOCOL_VERSION,
                executable_fingerprint: host.executable_fingerprint.clone(),
                session_count: host.registry.count(),
            };
            host.log.write("app attached");
            if write_frame(&mut writer, &welcome).await.is_ok() {
                serve_attached(&host, reader, writer).await;
            }
            host.detach(connection);
            host.log.write("app detached");
        }
        Opening::Retire { token } => {
            if !is_same_token(&token, &host.token) {
                host.log.write("refused a retire with a wrong token");
                return;
            }
            // Stays attached from here on, so no app attaches to a host on its way out.
            if !host.try_attach(connection) {
                let _ = write_frame(&mut writer, &Greeting::Busy).await;
                return;
            }
            host.log.write("retiring");
            let registry = Arc::clone(&host.registry);
            if let Err(error) = tokio::task::spawn_blocking(move || registry.kill_all()).await {
                host.log
                    .write(&format!("ending the sessions failed: {error}"));
            }
            let _ = write_frame(&mut writer, &Greeting::Retired).await;
            host.shutdown.notify_one();
        }
    }
}

/// Serve the attached app until it goes away: requests in, replies and session
/// output out. Slow requests run concurrently; every other request is answered
/// in arrival order by one worker, which keeps each session's keystrokes in order.
async fn serve_attached<R, W>(host: &Arc<Host>, mut reader: BufReader<R>, mut writer: W)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (outbound, mut outbound_queue) = mpsc::channel::<HostMessage>(OUTBOUND_CAPACITY);
    host.events.attach(outbound.clone());
    let writing = tokio::spawn(async move {
        forward_outbound(&mut outbound_queue, &mut writer).await;
    });

    let (ordered, ordered_queue) = mpsc::channel::<RequestFrame>(ORDERED_CAPACITY);
    let in_order = {
        let registry = Arc::clone(&host.registry);
        let outbound = outbound.clone();
        tokio::task::spawn_blocking(move || answer_in_order(&registry, ordered_queue, &outbound))
    };

    let mut buffer = Vec::new();
    loop {
        let frame = match read_frame::<_, RequestFrame>(&mut reader, &mut buffer).await {
            Ok(Some(frame)) => frame,
            Ok(None) => break,
            Err(error) => {
                host.log.write(&format!("dropping the app: {error}"));
                break;
            }
        };
        if frame.request.is_long_running() {
            let registry = Arc::clone(&host.registry);
            let outbound = outbound.clone();
            tokio::task::spawn_blocking(move || {
                // A reply nobody can receive any more: the app is gone.
                let _ = outbound.blocking_send(answer(&registry, frame));
            });
        } else if ordered.send(frame).await.is_err() {
            break;
        }
    }

    host.events.detach();
    drop(ordered);
    drop(outbound);
    if let Err(error) = in_order.await {
        host.log
            .write(&format!("the request worker failed: {error}"));
    }
    writing.abort();
}

/// Send the queued messages to the app in order. Whatever is already waiting
/// when a message arrives rides in the same write, so a burst of output chunks
/// costs one write and one flush instead of one pair each.
async fn forward_outbound<W>(queue: &mut mpsc::Receiver<HostMessage>, writer: &mut W)
where
    W: AsyncWrite + Unpin,
{
    let mut batch = Vec::new();
    while let Some(first) = queue.recv().await {
        batch.clear();
        let mut next = Some(first);
        while let Some(message) = next {
            if append_frame(&mut batch, &message).is_err() {
                return;
            }
            let is_batch_full = batch.len() >= OUTBOUND_BATCH_BYTES;
            next = if is_batch_full {
                None
            } else {
                queue.try_recv().ok()
            };
        }
        let is_write_failed =
            writer.write_all(&batch).await.is_err() || writer.flush().await.is_err();
        if is_write_failed {
            return;
        }
    }
}

#[cfg(test)]
mod tests;
