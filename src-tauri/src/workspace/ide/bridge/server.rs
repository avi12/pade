//! One editor connection: the token check, the version handshake, one submit,
//! its reply. Generic over the stream and over where a submit goes, so the
//! whole exchange is tested without a pipe or a window.

use std::future::Future;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufRead, AsyncRead, AsyncWrite, BufReader};

use crate::terminal::pty_host::protocol::{
    is_same_token, read_bounded_frame, write_frame, FrameError,
};
use crate::workspace::ide::bridge::protocol::{
    refusal_of, FailureReason, Greeting, Opening, Reply, Request, MAXIMUM_LINE_BYTES,
    PROTOCOL_VERSION,
};

/// How long an editor has to say hello once connected, and then to send its
/// submit once welcomed.
pub(crate) const FRAME_DEADLINE: Duration = Duration::from_secs(5);

/// How a submit handed to a window ended, as the window answers it.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Delivery {
    /// Typed into the session and submitted.
    Delivered,
    /// The window has no such session (any more).
    SessionGone,
    /// The window did not answer in time, or typing failed.
    NotDelivered,
}

/// Where a valid submit goes: the window that owns its session.
pub(crate) trait SessionRoute {
    /// Type `text` into session `session_id` and report how that ended.
    fn deliver(&self, session_id: &str, text: String) -> impl Future<Output = Delivery> + Send;
}

/// The reply that tells the editor how request `request_id` ended.
fn reply_for(request_id: u64, delivery: Delivery) -> Reply {
    match delivery {
        Delivery::Delivered => Reply::Delivered { request_id },
        Delivery::SessionGone => Reply::SessionGone { request_id },
        Delivery::NotDelivered => Reply::Failed {
            request_id,
            reason: FailureReason::NotDelivered,
        },
    }
}

/// The next line within `deadline`, `None` when the editor closed or stayed
/// silent too long.
async fn read_within<R, T>(
    reader: &mut R,
    buffer: &mut Vec<u8>,
    deadline: Duration,
) -> Result<Option<T>, FrameError>
where
    R: AsyncBufRead + Unpin,
    T: serde::de::DeserializeOwned,
{
    tokio::time::timeout(
        deadline,
        read_bounded_frame(reader, buffer, MAXIMUM_LINE_BYTES),
    )
    .await
    .unwrap_or(Ok(None))
}

/// Serve one editor connection to its end. A wrong token gets no answer at
/// all: the connection just closes, and nothing is written before a valid
/// hello.
pub(crate) async fn serve_connection<S, R>(
    stream: S,
    token: &str,
    route: &R,
    frame_deadline: Duration,
) -> Result<(), FrameError>
where
    S: AsyncRead + AsyncWrite + Unpin,
    R: SessionRoute,
{
    let (reader, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::new();

    let opening: Option<Opening> = read_within(&mut reader, &mut buffer, frame_deadline).await?;
    let Some(Opening::Hello {
        protocol_version,
        token: presented,
    }) = opening
    else {
        return Ok(());
    };
    if !is_same_token(&presented, token) {
        return Ok(());
    }
    let is_other_version = protocol_version != PROTOCOL_VERSION;
    if is_other_version {
        let mismatch = Greeting::VersionMismatch {
            protocol_version: PROTOCOL_VERSION,
        };
        return write_frame(&mut writer, &mismatch).await;
    }
    let welcome = Greeting::Welcome {
        protocol_version: PROTOCOL_VERSION,
    };
    write_frame(&mut writer, &welcome).await?;

    let request: Option<Request> = read_within(&mut reader, &mut buffer, frame_deadline).await?;
    let Some(Request::Submit {
        request_id,
        session_id,
        text,
    }) = request
    else {
        return Ok(());
    };
    let reply = match refusal_of(&text) {
        Some(reason) => Reply::Failed { request_id, reason },
        None => reply_for(request_id, route.deliver(&session_id, text).await),
    };
    write_frame(&mut writer, &reply).await
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, DuplexStream};

    use crate::test_support::assert_empty;
    use crate::workspace::ide::bridge::server::*;

    const TOKEN: &str = "d5bf6f1358c4495695e08c8a451dd9db";
    const KNOWN_SESSION: &str = "session-1";
    const PIPE_BYTES: usize = 1024 * 1024;
    const SHORT_DEADLINE: Duration = Duration::from_millis(50);

    /// A route that knows one session and records what it was asked to type.
    #[derive(Default)]
    struct FakeRoute {
        typed: Mutex<Vec<String>>,
    }

    impl SessionRoute for FakeRoute {
        fn deliver(&self, session_id: &str, text: String) -> impl Future<Output = Delivery> + Send {
            let is_known = session_id == KNOWN_SESSION;
            if is_known {
                self.typed.lock().expect("lock").push(text);
            }
            let delivery = if is_known {
                Delivery::Delivered
            } else {
                Delivery::SessionGone
            };
            std::future::ready(delivery)
        }
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
    }

    /// Send `lines` as the editor, serve the connection to its end, then read
    /// every line PADE answered with. The pipe buffer holds both directions.
    async fn exchange(route: &FakeRoute, lines: &[String]) -> Vec<String> {
        let (mut editor, pade): (DuplexStream, DuplexStream) = tokio::io::duplex(PIPE_BYTES);
        for line in lines {
            editor.write_all(line.as_bytes()).await.expect("write");
            editor.write_all(b"\n").await.expect("write");
        }
        serve_connection(pade, TOKEN, route, SHORT_DEADLINE)
            .await
            .expect("served");
        let mut answers = Vec::new();
        let mut reader = BufReader::new(editor).lines();
        while let Some(answer) = reader.next_line().await.expect("read") {
            answers.push(answer);
        }
        answers
    }

    fn hello(token: &str, version: u32) -> String {
        format!(r#"{{"type":"hello","protocolVersion":{version},"token":"{token}"}}"#)
    }

    fn submit(session_id: &str, text: &str) -> String {
        let text = serde_json::to_string(text).expect("serializable");
        format!(r#"{{"type":"submit","requestId":9,"sessionId":"{session_id}","text":{text}}}"#)
    }

    #[test]
    fn a_submit_is_delivered_and_answered() {
        let route = FakeRoute::default();
        let answers = runtime().block_on(exchange(
            &route,
            &[
                hello(TOKEN, 1),
                submit(KNOWN_SESSION, "change this\nplease"),
            ],
        ));
        assert_eq!(
            answers,
            [
                r#"{"type":"welcome","protocolVersion":1}"#,
                r#"{"type":"delivered","requestId":9}"#
            ]
        );
        assert_eq!(*route.typed.lock().expect("lock"), ["change this\nplease"]);
    }

    #[test]
    fn a_wrong_token_gets_no_answer() {
        let route = FakeRoute::default();
        let answers = runtime().block_on(exchange(
            &route,
            &[hello("0000", 1), submit(KNOWN_SESSION, "change this")],
        ));
        assert_empty(&answers);
        assert_empty(&route.typed.lock().expect("lock"));
    }

    #[test]
    fn another_version_is_told_ours() {
        let answers = runtime().block_on(exchange(&FakeRoute::default(), &[hello(TOKEN, 2)]));
        assert_eq!(
            answers,
            [r#"{"type":"versionMismatch","protocolVersion":1}"#]
        );
    }

    #[test]
    fn an_unknown_session_is_gone() {
        let answers = runtime().block_on(exchange(
            &FakeRoute::default(),
            &[hello(TOKEN, 1), submit("session-2", "change this")],
        ));
        assert_eq!(
            answers.get(1).map(String::as_str),
            Some(r#"{"type":"sessionGone","requestId":9}"#)
        );
    }

    #[test]
    fn unsafe_or_oversized_text_is_refused_untyped() {
        let route = FakeRoute::default();
        let escape = runtime().block_on(exchange(
            &route,
            &[hello(TOKEN, 1), submit(KNOWN_SESSION, "a\u{1b}[201~b")],
        ));
        assert_eq!(
            escape.get(1).map(String::as_str),
            Some(r#"{"type":"failed","requestId":9,"reason":"invalidText"}"#)
        );
        let oversized = "x".repeat(crate::workspace::ide::bridge::protocol::MAXIMUM_TEXT_BYTES + 1);
        let large = runtime().block_on(exchange(
            &route,
            &[hello(TOKEN, 1), submit(KNOWN_SESSION, &oversized)],
        ));
        assert_eq!(
            large.get(1).map(String::as_str),
            Some(r#"{"type":"failed","requestId":9,"reason":"tooLarge"}"#)
        );
        assert_empty(&route.typed.lock().expect("lock"));
    }

    #[test]
    fn a_silent_editor_is_dropped() {
        let answers = runtime().block_on(exchange(&FakeRoute::default(), &[]));
        assert_empty(&answers);
    }
}
