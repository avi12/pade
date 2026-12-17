use crate::terminal::pty_host::protocol::{HostMessage, Outcome, Request};
use crate::terminal::pty_host::server::dispatch::outcome_of;
use crate::terminal::pty_host::server::*;
use crate::terminal::session::registry::SessionError;
use tokio::io::AsyncWrite;

const POLL_MILLISECONDS: u64 = 20;
const SERVE_TIMEOUT_SECONDS: u64 = 10;

type Link = (
    BufReader<tokio::io::ReadHalf<transport::ClientStream>>,
    tokio::io::WriteHalf<transport::ClientStream>,
);

/// Connect, send `opening`, and read the greeting (`None`: dropped unanswered).
async fn open(endpoint: &str, opening: &Opening) -> (Option<Greeting>, Link) {
    let stream = transport::connect(endpoint).await.expect("connected");
    let (read_half, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);
    write_frame(&mut writer, opening).await.expect("sent");
    let mut buffer = Vec::new();
    let greeting = read_frame(&mut reader, &mut buffer)
        .await
        .unwrap_or_default();
    (greeting, (reader, writer))
}

/// The whole handshake against a real host on a real pipe, in-process: a
/// wrong token gets no answer, the right one attaches, a second app is
/// turned away while the first is attached, and a retire ends the host.
#[test]
fn the_handshake_guards_the_host_and_a_retire_ends_it() {
    let root = std::env::temp_dir().join(format!("pade-pty-host-handshake-{}", std::process::id()));
    let paths = HostPaths::under(&root, "instance");
    std::fs::create_dir_all(paths.instance_directory()).expect("instance directory");
    let log = Arc::new(HostLog::start(paths.log_file()));
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");

    runtime.block_on(async {
        let serving = {
            let paths = paths.clone();
            tokio::spawn(async move { serve(&paths, &log).await })
        };
        let state = loop {
            if let Some(state) = read_state(&paths.state_file()) {
                break state;
            }
            tokio::time::sleep(Duration::from_millis(POLL_MILLISECONDS)).await;
        };
        let hello = |token: &str| Opening::Hello {
            protocol_version: PROTOCOL_VERSION,
            token: token.to_string(),
        };

        let (refused, _) = open(&state.endpoint, &hello("wrong")).await;
        assert_eq!(refused, None, "a wrong token gets no answer");

        let (welcome, attached) = open(&state.endpoint, &hello(&state.token)).await;
        assert!(
            matches!(
                welcome,
                Some(Greeting::Welcome {
                    session_count: 0,
                    ..
                })
            ),
            "{welcome:?}"
        );
        let (busy, _) = open(&state.endpoint, &hello(&state.token)).await;
        assert_eq!(busy, Some(Greeting::Busy));

        let (mismatch, _) = open(
            &state.endpoint,
            &Opening::Hello {
                protocol_version: PROTOCOL_VERSION + 1,
                token: state.token.clone(),
            },
        )
        .await;
        assert_eq!(
            mismatch,
            Some(Greeting::VersionMismatch {
                protocol_version: PROTOCOL_VERSION
            })
        );

        drop(attached);
        let retire = Opening::Retire {
            token: state.token.clone(),
        };
        let retired = loop {
            let (greeting, _) = open(&state.endpoint, &retire).await;
            let is_unexpected_greeting = greeting != Some(Greeting::Busy);
            if is_unexpected_greeting {
                break greeting;
            }
            tokio::time::sleep(Duration::from_millis(POLL_MILLISECONDS)).await;
        };
        assert_eq!(retired, Some(Greeting::Retired));
        tokio::time::timeout(Duration::from_secs(SERVE_TIMEOUT_SECONDS), serving)
            .await
            .expect("the host stops serving")
            .expect("serve task");
    });
    let _ = std::fs::remove_dir_all(&root);
}

fn idle_registry() -> Arc<SessionRegistry> {
    SessionRegistry::new(Arc::new(HostEvents::default()))
}

#[test]
fn requests_against_unknown_sessions_answer_like_the_app_always_did() {
    let registry = idle_registry();
    assert_eq!(
        outcome_of(
            &registry,
            Request::Transcript {
                owner: "main".into(),
                id: "nobody".into()
            }
        ),
        Outcome::Transcript {
            text: String::new()
        }
    );
    assert_eq!(
        outcome_of(&registry, Request::List { owner: None }),
        Outcome::Sessions {
            sessions: Vec::new()
        }
    );
    assert_eq!(
        outcome_of(
            &registry,
            Request::Transfer {
                from: "main".into(),
                to: "w-1".into(),
                ids: vec!["gone".into()]
            }
        ),
        Outcome::Failed {
            error: SessionError::Missing { id: "gone".into() }
        }
    );
}

#[test]
fn one_app_attaches_at_a_time() {
    let host = Host {
        registry: idle_registry(),
        events: Arc::new(HostEvents::default()),
        token: "t".into(),
        executable_fingerprint: String::new(),
        attached: Mutex::new(None),
        shutdown: Notify::new(),
        log: Arc::new(HostLog {
            path: std::env::temp_dir().join("pade-pty-host-test.log"),
        }),
    };
    assert!(host.try_attach(1));
    assert!(!host.try_attach(2), "a second app is turned away");
    host.detach(2);
    assert!(host.is_attached(), "only the attached connection detaches");
    host.detach(1);
    assert!(host.try_attach(2));
}

/// Counts how often a write and a flush reach it, keeping the bytes.
#[derive(Default)]
struct CountingWriter {
    bytes: Vec<u8>,
    writes: usize,
    flushes: usize,
}

impl AsyncWrite for CountingWriter {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        _context: &mut std::task::Context<'_>,
        buffer: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        self.writes += 1;
        self.bytes.extend_from_slice(buffer);
        std::task::Poll::Ready(Ok(buffer.len()))
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        _context: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        self.flushes += 1;
        std::task::Poll::Ready(Ok(()))
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        _context: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }
}

#[test]
fn a_burst_of_output_shares_one_write_and_keeps_its_order() {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime")
        .block_on(burst_shares_one_write());
}

async fn burst_shares_one_write() {
    const CHUNKS: u64 = 50;
    let (sender, mut queue) = mpsc::channel(usize::try_from(CHUNKS).expect("fits"));
    for i_chunk in 1..=CHUNKS {
        let output = HostMessage::Output {
            id: "s".into(),
            owner: "main".into(),
            data: format!("chunk {i_chunk} \u{e9}"),
            sequence: i_chunk,
        };
        sender.send(output).await.expect("queued");
    }
    drop(sender);
    let mut writer = CountingWriter::default();
    forward_outbound(&mut queue, &mut writer).await;
    assert_eq!((writer.writes, writer.flushes), (1, 1));
    let mut reader = BufReader::new(writer.bytes.as_slice());
    let mut buffer = Vec::new();
    for i_chunk in 1..=CHUNKS {
        let message = read_frame::<_, HostMessage>(&mut reader, &mut buffer)
            .await
            .expect("read")
            .expect("a frame");
        let HostMessage::Output { sequence, data, .. } = message else {
            panic!("not output");
        };
        assert_eq!(
            (sequence, data),
            (i_chunk, format!("chunk {i_chunk} \u{e9}"))
        );
    }
}
