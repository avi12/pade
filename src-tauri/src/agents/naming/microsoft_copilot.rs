//! Microsoft Copilot as a session-name source, as the personal Microsoft
//! account Windows is already signed in to.
//!
//!   1. A token comes from Microsoft's `msalruntime.dll` (Git for Windows ships
//!      it), silently, through a PowerShell helper (`microsoft_copilot_token.ps1`): this
//!      crate forbids `unsafe`, so it never calls the DLL itself. The token is
//!      cached for a while, so a burst of calls pays the PowerShell start once.
//!   2. The chat is the `SignalR` socket on `substrate.office.com` that
//!      Microsoft's Copilot opens: a handshake, then one `chat` call whose reply
//!      comes back as the call's result. The request is the one Edge's Copilot
//!      sidebar sends (`source=edgeweb`, `scenario=EdgeWebFreeConsumerCopilot`,
//!      `agentHost=Bizchat.Sidepane`), whose free allowance is far larger than
//!      the Office-web consumer scenario's: the sidebar scenario meters a daily
//!      `CostQuota` of a few hundred, where the Office one is 50 a day. Every
//!      naming call starts a fresh conversation, so the per-conversation cap the
//!      sidebar also carries never bites.
//!
//! Every call spends one of the day's allowance, so a spent one parks Copilot
//! until the reset the hub names (`allowance`). Each call also leaves a chat in
//! the account's Copilot history. Best-effort by design: every failure returns
//! `None`, so `naming.rs` falls back to the agent CLI (`claude -p` / `codex
//! exec`). Runs on the naming worker thread (`spawn_blocking`), so the blocking
//! calls never touch the UI thread.

use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Map, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{client::IntoClientRequest, Message, WebSocket};
use url::Url;
use uuid::Uuid;

use crate::agents::naming::{run_agent_reply, session_naming_prompt, NAME_TIMEOUT};
use crate::util::base64_encode;
use allowance::ResetTime;
use frame::Frame;

pub(crate) use allowance::{naming_pause, NamingPause};

mod allowance;
mod frame;

const HTTP_UNAUTHORIZED: u16 = 401;

const HUB: &str = "wss://substrate.office.com";
/// The hub path the chat socket connects to, under [`HUB`].
const CHAT_HUB_PATH: &str = "/m365Copilot/Chathub/";
/// The Edge Copilot side-panel host's origin, which the hub checks. Matching it
/// goes with the Edge sidebar scenario below.
const ORIGIN: &str = "https://cr.m365copilotapp.svc.cloud.microsoft";
/// The request PADE sends is the one Edge's Copilot sidebar sends, not the
/// Office-web consumer one: its free allowance is far larger. These four name
/// that scenario to the hub and travel together (`source` also tags the `chat`
/// call). `source` is sent wrapped in the literal quotes the hub expects.
const SOURCE: &str = "edgeweb";
const PRODUCT: &str = "Edge";
const AGENT_HOST: &str = "Bizchat.Sidepane";
const SCENARIO: &str = "EdgeWebFreeConsumerCopilot";
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
     (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0";
/// What the hub expects after each `SignalR` message.
const RECORD_END: char = '\u{1e}';
/// The helper that prints a token, run by PowerShell.
const TOKEN_SCRIPT: &str = include_str!("microsoft_copilot_token.ps1");
/// The environment variable that names `msalruntime.dll`, for the helper and
/// for overriding where this looks for it.
const MSAL_RUNTIME_VARIABLE: &str = "PADE_MSALRUNTIME";
/// The folders Git for Windows keeps its libraries in: newer releases moved
/// them from `mingw64` to `ucrt64`.
const GIT_ENVIRONMENTS: [&str; 2] = ["ucrt64", "mingw64"];
const MSAL_RUNTIME_FILE: &str = "msalruntime.dll";
const POWERSHELL_FLAGS: [&str; 5] = [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
];

/// How long a token is reused. They last longer; this keeps one fresh.
const TOKEN_LIFETIME: Duration = Duration::from_mins(20);

/// How long to block on any single socket read before looping back to re-check
/// the overall deadline - so a silent server can't wedge the naming worker.
const SOCKET_READ_TIMEOUT: Duration = Duration::from_secs(8);

/// `SignalR` message types this client reacts to.
const SIGNALR_RESULT: u64 = 2;
const SIGNALR_COMPLETION: u64 = 3;
const SIGNALR_CLOSE: u64 = 7;

/// A token and when it was minted. Locked only to read or replace it.
static TOKEN: Mutex<Option<(String, Instant)>> = Mutex::new(None);
/// Held while a token is minted (seconds of PowerShell), so concurrent misses
/// wait for one mint without blocking a caller that only reads [`TOKEN`].
static MINTING: Mutex<()> = Mutex::new(());

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

/// Why a chat gave no reply.
#[derive(Debug, PartialEq)]
enum ChatError {
    /// The hub turned the token away, so the cached one is stale.
    TokenRefused,
    /// The day's free messages are used up, until the reset the hub names.
    AllowanceSpent(Option<ResetTime>),
    /// The chat was sent and no reply came of it.
    Unanswered,
    /// The chat never reached the hub.
    Failed,
}

/// Why a prompt got no reply, as far as its sender needs to know.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoReply {
    /// Nothing was spent, so asking again later is free.
    NotAsked,
    /// A chat was spent and nothing usable came back.
    Unusable,
}

/// Name a live session from its (cleaned) transcript via a Copilot chat. `None`
/// on any failure so naming falls back to the agent CLI. Project naming stays
/// with the agent CLI / heuristic (it works from a file list, not a
/// conversation); Copilot only names live sessions.
pub(crate) fn suggest_session_name(transcript: &str) -> Result<String, NoReply> {
    run_chat(&session_naming_prompt(transcript))
}

/// Run one chat turn and return the reply text, or whether a failed one spent a
/// chat. Session naming and the dashboard's summaries both ask here.
pub(crate) fn run_chat(prompt: &str) -> Result<String, NoReply> {
    run_chat_if(prompt, &|| true)
}

/// [`run_chat`], sent only if `may_send` still holds once the token is in hand:
/// minting one takes seconds, in which the reason to ask can pass.
pub(crate) fn run_chat_if(prompt: &str, may_send: &dyn Fn() -> bool) -> Result<String, NoReply> {
    if naming_pause().is_some() {
        return Err(NoReply::NotAsked);
    }
    let token = cached_token()
        .filter(|_| may_send())
        .ok_or(NoReply::NotAsked)?;
    let refused = token.clone();
    chat(HUB, &token, prompt).map_err(|error| match error {
        ChatError::AllowanceSpent(reset) => {
            allowance::remember_spent(reset);
            NoReply::NotAsked
        }
        ChatError::TokenRefused => {
            forget_token(&mut lock(&TOKEN), &refused);
            NoReply::NotAsked
        }
        ChatError::Unanswered => NoReply::Unusable,
        ChatError::Failed => NoReply::NotAsked,
    })
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn fresh_token() -> Option<String> {
    let cached = lock(&TOKEN);
    let (token, minted) = cached.as_ref()?;
    let is_token_fresh = minted.elapsed() < TOKEN_LIFETIME;
    is_token_fresh.then(|| token.clone())
}

/// The cached token while it is fresh, else a new one from Windows.
fn cached_token() -> Option<String> {
    if let Some(token) = fresh_token() {
        return Some(token);
    }
    let _minting = lock(&MINTING);
    if let Some(token) = fresh_token() {
        return Some(token);
    }
    let token = windows_token()?;
    *lock(&TOKEN) = Some((token.clone(), Instant::now()));
    Some(token)
}

/// Drop the cached token after the service refused `refused` - but only while
/// it is still that token, so a caller whose old token was refused never
/// throws away the fresh one another caller just minted.
fn forget_token(cached: &mut Option<(String, Instant)>, refused: &str) {
    let is_refused_token = cached.as_ref().is_some_and(|(token, _)| token == refused);
    if is_refused_token {
        *cached = None;
    }
}

/// Where Git for Windows may keep `msalruntime.dll` under `root`, newest layout first.
fn git_dlls(root: &Path) -> [PathBuf; GIT_ENVIRONMENTS.len()] {
    GIT_ENVIRONMENTS.map(|environment| {
        root.join("Git")
            .join(environment)
            .join("bin")
            .join(MSAL_RUNTIME_FILE)
    })
}

/// `msalruntime.dll`: the one `PADE_MSALRUNTIME` names, else the copy in Git
/// for Windows.
fn msal_runtime() -> Option<PathBuf> {
    if let Some(named) = std::env::var_os(MSAL_RUNTIME_VARIABLE) {
        return Some(PathBuf::from(named));
    }
    ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .flat_map(|root| git_dlls(Path::new(&root)))
        .chain(
            std::env::var_os("LOCALAPPDATA")
                .into_iter()
                .flat_map(|root| git_dlls(&Path::new(&root).join("Programs"))),
        )
        .find(|dll| dll.is_file())
}

/// A token for the personal Microsoft account Windows is signed in to.
fn windows_token() -> Option<String> {
    let dll = msal_runtime()?;
    let script = format!(
        "$env:{MSAL_RUNTIME_VARIABLE} = '{}'\n{TOKEN_SCRIPT}",
        dll.display().to_string().replace('\'', "''")
    );
    let token = run_agent_reply(
        Path::new("powershell.exe"),
        &POWERSHELL_FLAGS,
        encode_command(&script),
    )?;
    let trimmed = token.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// PowerShell's `-EncodedCommand` form: the script as UTF-16LE, in base64.
fn encode_command(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64_encode(&bytes)
}

/// Bound each socket read so a quiet server can't hang the worker; the read loop
/// still re-checks the wall-clock deadline between reads.
fn arm_read_timeout(socket: &mut Socket) {
    match socket.get_mut() {
        MaybeTlsStream::Plain(stream) => {
            let _ = stream.set_read_timeout(Some(SOCKET_READ_TIMEOUT));
        }
        MaybeTlsStream::Rustls(stream) => {
            let _ = stream.get_ref().set_read_timeout(Some(SOCKET_READ_TIMEOUT));
        }
        _ => {}
    }
}

/// One `SignalR` message: its JSON and the record separator.
fn record(value: &Value) -> Message {
    Message::text(format!("{value}{RECORD_END}"))
}

/// The `chat` call, with the least the hub accepts: no web search, no plugins,
/// and a new conversation every time.
fn chat_call(id: &str, prompt: &str) -> Value {
    json!({
        "arguments": [{
            "source": SOURCE,
            "clientCorrelationId": id,
            "sessionId": id,
            "requestId": id,
            "traceId": id,
            "isStartOfSession": true,
            "optionsSets": ["enable_msa_user"],
            "streamingMode": "ConciseWithPadding",
            "options": {},
            "extraExtensionParameters": {},
            "allowedMessageTypes": ["Chat", "Progress", "EndOfRequest"],
            "sliceIds": [],
            "threadLevelGptId": {},
            "message": {
                "author": "user",
                "inputMethod": "Keyboard",
                "text": prompt,
                "requestId": id,
                "locale": "en-us",
                "messageType": "Chat",
                "experienceType": "Default",
                "adaptiveCards": [],
            },
            "plugins": [],
            "tone": "Magic",
            "disconnectBehavior": "continue",
        }],
        "invocationId": "0",
        "target": "chat",
        "type": 4,
    })
}

/// The reply in a finished `chat` call (`SignalR`'s type 2 message), or why there
/// isn't one.
fn reply_of(call: Frame) -> Result<String, ChatError> {
    let item = call.item.unwrap_or_default();
    let meter = item
        .result
        .as_ref()
        .and_then(|result| result.metering_information.first());
    let is_allowance_spent = meter.is_some_and(|meter| {
        meter.has_access == Some(false) || meter.remaining_allowance == Some(0.0)
    });
    if is_allowance_spent {
        let reset = meter.and_then(|meter| meter.reset_at);
        return Err(ChatError::AllowanceSpent(reset));
    }
    let is_success = item.result.and_then(|result| result.value).as_deref() == Some("Success");
    if !is_success {
        return Err(ChatError::Unanswered);
    }
    // The chat's own answer is the last bot message that has text and isn't a
    // progress note, hint or other typed message.
    item.messages
        .iter()
        .filter(|message| message.author.as_deref() == Some("bot") && !message.is_typed)
        .filter_map(|message| message.text.as_deref())
        .next_back()
        .map(str::trim)
        .filter(|reply| !reply.is_empty())
        .map(str::to_string)
        .ok_or(ChatError::Unanswered)
}

/// The chat hub address, built from structured query pairs (the `url` crate
/// percent-encodes each) so the request stays readable and maintainable.
fn chat_url(hub: &str, token: &str, id: &str) -> Option<Url> {
    let mut url = Url::parse(hub).ok()?;
    url.set_path(CHAT_HUB_PATH);
    url.query_pairs_mut()
        .append_pair("chatsessionid", id)
        .append_pair("clientrequestid", id)
        .append_pair("X-SessionId", &Uuid::new_v4().to_string())
        .append_pair("ConversationId", &Uuid::new_v4().to_string())
        .append_pair("access_token", token)
        .append_pair("source", &format!("\"{SOURCE}\""))
        .append_pair("product", PRODUCT)
        .append_pair("agentHost", AGENT_HOST)
        .append_pair("licenseType", "Free")
        .append_pair("isEdu", "false")
        .append_pair("agent", "web")
        .append_pair("scenario", SCENARIO);
    Some(url)
}

/// One chat against `hub`: the reply's text.
fn chat(hub: &str, token: &str, prompt: &str) -> Result<String, ChatError> {
    let id = Uuid::new_v4().simple().to_string();
    let url = chat_url(hub, token, &id).ok_or(ChatError::Failed)?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|_| ChatError::Failed)?;
    let headers = request.headers_mut();
    headers.insert("origin", ORIGIN.parse().map_err(|_| ChatError::Failed)?);
    headers.insert(
        "user-agent",
        USER_AGENT.parse().map_err(|_| ChatError::Failed)?,
    );

    let (mut socket, _response) = tungstenite::connect(request).map_err(|error| match error {
        // The hub turns away a token it doesn't take with a 401.
        tungstenite::Error::Http(response) if response.status() == HTTP_UNAUTHORIZED => {
            ChatError::TokenRefused
        }
        _ => ChatError::Failed,
    })?;
    arm_read_timeout(&mut socket);
    let reply = converse(&mut socket, &id, prompt);
    let _ = socket.close(None);
    reply
}

/// The handshake, the `chat` call, and the wait for its result.
fn converse(socket: &mut Socket, id: &str, prompt: &str) -> Result<String, ChatError> {
    socket
        .send(record(&json!({ "protocol": "json", "version": 1 })))
        .map_err(|_| ChatError::Failed)?;

    let started = Instant::now();
    let mut is_asked = false;
    loop {
        let is_within_name_timeout = started.elapsed() < NAME_TIMEOUT;
        if !is_within_name_timeout {
            break;
        }

        let message = match socket.read() {
            Ok(message) => message,
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue;
            }
            Err(_) => return Err(lost(is_asked)),
        };
        let Message::Text(text) = message else {
            if matches!(message, Message::Close(_)) {
                return Err(lost(is_asked));
            }
            continue;
        };
        for part in text.split(RECORD_END).filter(|part| !part.is_empty()) {
            let Ok(fields) = serde_json::from_str::<Map<String, Value>>(part) else {
                continue;
            };
            // `{}` answers the handshake: now the chat can be asked.
            let is_handshake_answer = fields.is_empty();
            let is_unsolicited_handshake = is_handshake_answer && !is_asked;
            if is_unsolicited_handshake {
                is_asked = true;
                socket
                    .send(record(&chat_call(id, prompt)))
                    .map_err(|_| ChatError::Failed)?;
                continue;
            }
            let Ok(frame) = Frame::deserialize(Value::Object(fields)) else {
                continue;
            };
            match frame.kind {
                Some(SIGNALR_RESULT) => return reply_of(frame),
                Some(SIGNALR_COMPLETION | SIGNALR_CLOSE) => return Err(lost(is_asked)),
                _ => {}
            }
        }
    }
    Err(lost(is_asked))
}

/// How a conversation that ended without a result failed.
fn lost(is_asked: bool) -> ChatError {
    if is_asked {
        ChatError::Unanswered
    } else {
        ChatError::Failed
    }
}

#[cfg(test)]
mod tests {
    use crate::agents::naming::microsoft_copilot::*;
    use std::net::TcpListener;

    #[test]
    fn a_refused_token_never_clears_a_newer_one() {
        let mut cached = Some(("new".to_string(), Instant::now()));
        forget_token(&mut cached, "old");
        assert!(cached.is_some());
        forget_token(&mut cached, "new");
        assert!(cached.is_none());
    }

    #[test]
    fn git_dlls_try_the_newer_ucrt64_layout_first() {
        assert_eq!(
            git_dlls(Path::new("root")),
            [
                Path::new("root/Git/ucrt64/bin/msalruntime.dll"),
                Path::new("root/Git/mingw64/bin/msalruntime.dll"),
            ]
        );
    }

    /// A fake hub on a local port: it answers the handshake, checks the URL and
    /// the `chat` call, and replies the way the real one does, with a hint and
    /// then the answer in a type 2 frame. Returns its address.
    fn fake_hub(result: Value) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
        let address = format!("ws://{}", listener.local_addr().expect("a local address"));
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().expect("a client");
            let mut seen_url = String::new();
            let callback =
                |request: &tungstenite::handshake::server::Request,
                 response: tungstenite::handshake::server::Response| {
                    seen_url = request.uri().to_string();
                    Ok(response)
                };
            let mut socket = tungstenite::accept_hdr(stream, callback).expect("a handshake");
            assert!(
                seen_url.starts_with("/m365Copilot/Chathub/?")
                    && seen_url.contains("access_token=a-token"),
                "{seen_url}"
            );
            while let Ok(Message::Text(text)) = socket.read() {
                let frame: Value =
                    serde_json::from_str(text.trim_end_matches(RECORD_END)).expect("a frame");
                let is_json_protocol = frame["protocol"] == "json";
                if is_json_protocol {
                    socket.send(record(&json!({}))).expect("answer");
                } else {
                    let is_chat_frame = frame["target"] == "chat";
                    if is_chat_frame {
                        let sent = &frame["arguments"][0]["message"];
                        assert!(sent["text"].as_str().expect("text").starts_with("Name it"));
                        socket
                            .send(record(&json!({ "type": 1, "target": "update" })))
                            .expect("update");
                        socket.send(record(&result)).expect("result");
                    }
                }
            }
        });
        address
    }

    fn answered(messages: &Value, metering: &Value) -> Value {
        json!({ "type": 2, "invocationId": "0", "item": {
            "messages": messages,
            "result": { "value": "Success", "meteringInformation": metering },
        }})
    }

    #[test]
    fn a_chat_answers_with_the_last_untyped_bot_text() {
        let messages = json!([
            { "author": "user", "text": "Name it" },
            { "author": "bot", "messageType": "HintInvocation", "text": "respond_language()" },
            { "author": "bot", "text": "Fix login bug\n" },
        ]);
        let hub = fake_hub(answered(
            &messages,
            &json!([{ "hasAccess": true, "remainingAllowance": 40 }]),
        ));
        assert_eq!(
            chat(&hub, "a-token", "Name it please"),
            Ok("Fix login bug".to_string())
        );
    }

    #[test]
    fn a_spent_allowance_is_reported_as_spent() {
        let hub = fake_hub(answered(
            &json!([{ "author": "bot", "text": "late" }]),
            &json!([{ "hasAccess": false, "remainingAllowance": 0, "resetAt": "2026-10-22T00:00:00+00:00" }]),
        ));
        assert_eq!(
            chat(&hub, "a-token", "Name it please"),
            Err(ChatError::AllowanceSpent(
                ResetTime::try_from("2026-10-22T00:00:00+00:00".to_string()).ok()
            ))
        );
    }

    fn reply_to(frame: Value) -> Result<String, ChatError> {
        reply_of(serde_json::from_value(frame).expect("a frame"))
    }

    #[test]
    fn a_refused_result_is_a_failure() {
        let refused = json!({ "type": 2, "item": { "result": { "value": "Throttled" } } });
        assert_eq!(reply_to(refused), Err(ChatError::Unanswered));
    }

    #[test]
    fn a_result_with_no_bot_text_is_a_failure() {
        let hints_only = answered(
            &json!([{ "author": "bot", "messageType": "Progress", "text": "Just a sec" }]),
            &json!([]),
        );
        assert_eq!(reply_to(hints_only), Err(ChatError::Unanswered));
    }

    #[test]
    fn an_encoded_command_is_utf16_little_endian_base64() {
        assert_eq!(encode_command("a"), "YQA=");
        assert_eq!(encode_command("ab"), "YQBiAA==");
        assert_eq!(encode_command("abc"), "YQBiAGMA");
    }

    /// Spends one of the day's 50 free messages: run by hand with `--ignored`.
    #[test]
    #[ignore = "talks to the real Copilot"]
    fn a_live_session_is_named() {
        let transcript = "user: the login page rejects valid passwords after the session timeout
agent: found the bug in the token refresh and fixed it";
        let name = suggest_session_name(transcript);
        eprintln!("{name:?}");
        assert!(name.is_ok());
    }
}
