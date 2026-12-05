# Handoff: bring Copilot naming and summaries back to life (copilot.com chat hub)

> Local working doc. Read `CLAUDE.md` first and follow it (full-word names, no
> abbreviations, `is_` booleans, named conditions, `unsafe` forbidden in the main crate,
> `unwrap_used` denied, clippy pedantic, update `ARCHITECTURE.md` + `docs/requirements.md`
> in the same change, digestible conventional commits, push after each verified one).

## TL;DR

`src-tauri/src/agents/copilot.rs` has been returning `None` for weeks. `naming.rs` and
`summary.rs` fall back to the agent CLI **silently**, so nothing looked broken. The anonymous
guest chat it speaks (`copilot.microsoft.com/c/api/chat`, hashcash, cookie from
`POST /c/api/start`) is dead for text: the first `send` now gets `challenge` with a null
method (a Cloudflare Turnstile gate that only a browser answers). Verified 2026-10-21 by
running this crate's own `copilot.rs`, unchanged, in a scratch crate: it returns `None`.

**Replace the transport.** The same chat works headlessly, with no Turnstile, over the
**Microsoft 365 chat hub** that the new `copilot.com` page uses, with a token for the
personal Microsoft account Windows is signed in to. I proved it end to end from Node and
from a Rust implementation in UpNext (`C:\repositories\third-party\upnext\src\llm\copilot.rs`
and `copilot_token.ps1`, branch `copilot-backend`, PR zytocc/upnext#16). Port that to pade.

## Why the old path died (so nobody re-tries it)

| Tried                                                                                                                 | Result                                                                                   |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Guest cookie + hashcash on `/c/api/chat` (this crate)                                                                 | `challenge` method `null` after the first `send`; no reply                               |
| The same from real headless Edge on a `support.microsoft.com` page (the `reverse-engineer-copliot` extension's trick) | same null challenge                                                                      |
| MSAL token (`14638111-...`, scope `140e65af-.../chatai.readwrite`) on `/c/api/chat`                                   | socket opens, text `send` still gets the null challenge (voice works, text does not)     |
| Raw WinRT WAM (`WebAuthenticationCoreManager`) for any of these clients                                               | `0x80860003`; only `msalruntime.dll` with `msal_request_type=consumer_passthrough` works |

Why: `copilot.microsoft.com` stopped being the web app on 2026-09-20 and redirects to
`https://copilot.com/chat` (the Microsoft 365 "midgard" front end). The old `/c/api/*`
API still serves voice (any-stt's notes say so) but text is challenged. `reverse-engineer-copliot`
was last verified 2026-07-05, before the move.

## The mechanism that works

1. **Token**: `msalruntime.dll` (MIT, ships in Git for Windows at
   `...\Git\mingw64\bin\msalruntime.dll`; not in Edge, WebView2 or System32), silent sign-in:
   - client id `c0ab8ce9-e9a0-42e7-b064-33d422df41f1` (the nested app copilot.com brokers)
   - authority `https://login.microsoftonline.com/consumers`
   - scope `https://substrate.office.com/sydney/v2/.default`
   - redirect `https://login.microsoftonline.com/common/oauth2/nativeclient`
   - additional parameter `msal_request_type` = `consumer_passthrough` (without it: `0x80860003`)
   - result: a 5-segment `dir`/`A256CBC-HS512` JWE, about 1825 characters, opaque.
     The main crate forbids `unsafe`, so call the DLL from a PowerShell P/Invoke helper (script
     below) or a new workspace member like `process-priority`. The helper below is proven.
2. **Socket**: `wss://substrate.office.com/m365Copilot/Chathub/?chatsessionid={hex32}&clientrequestid={hex32}&X-SessionId={uuid}&ConversationId={uuid}&access_token={token}&source=%22officeweb%22&product=Office&agentHost=Bizchat.FullScreen&licenseType=Free&isEdu=false&agent=web&scenario=OfficeWebFreeConsumerCopilot`
   - Headers: `Origin: https://copilot.com`, a Chrome/Edge `User-Agent`.
   - The path's `{oid}@{tid}` segment is ignored (empty and all-zero both work); the token
     identifies the user. `XRoutingParameterSessionKey` and the long `variants=` list are optional.
   - **Do not send `feature.EnableCloudflareTurnstileValidation` in `variants`** (the page does,
     which is what makes it ask for Turnstile). Leaving `variants` out entirely works.
   - The extra parameters (`source` .. `scenario`) are required: without them the upgrade fails.
   - A bad or wrong-scope token gets `401` on the upgrade.
3. **Protocol**: SignalR JSON. Every message is JSON followed by the record separator `U+001E`.
   - client: `{"protocol":"json","version":1}` -> server: `{}`
   - client: one invocation:
     ```json
     {
       "arguments": [
         {
           "source": "officeweb",
           "clientCorrelationId": "<id>",
           "sessionId": "<id>",
           "requestId": "<id>",
           "traceId": "<id>",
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
             "text": "<prompt>",
             "requestId": "<id>",
             "locale": "en-us",
             "messageType": "Chat",
             "experienceType": "Default",
             "adaptiveCards": []
           },
           "plugins": [],
           "tone": "Magic",
           "disconnectBehavior": "continue"
         }
       ],
       "invocationId": "0",
       "target": "chat",
       "type": 4
     }
     ```
     This is the minimum I found; `plugins: []` also turns off web search. A 100,000-character
     prompt was accepted.
   - server streams `{"type":1,"target":"update",...}` frames (progress, deltas), then the
     result `{"type":2,"invocationId":"0","item":{...}}`, then `{"type":3,"invocationId":"0"}`.
   - **The answer** is in the type 2 frame: `item.messages` -> the last entry with
     `author == "bot"`, no `messageType`, and a `text`. Other bot entries are typed (hints,
     progress). Do not rebuild it from the `update` deltas.
   - `item.result.value` is `"Success"` otherwise treat as a failure.
   - `item.result.meteringInformation[0]` = `{hasAccess, totalAllowance: 50, remainingAllowance,
     resetAt}`. **The free account gets 50 messages a day.** Treat `hasAccess == false` or
     `remainingAllowance == 0` as "spent, back off until `resetAt`".
   - Sending `{"type":6}` pings is optional for one short call.

## What to do in pade

- `src-tauri/src/agents/copilot.rs`: rewrite behind the **same two entry points**
  (`suggest_session_name`, `run_chat`) so `naming.rs` and `summary.rs` don't change shape.
  Keep it blocking (`tungstenite` 0.30 is already a dependency; `connect` handles `wss`).
  Keep returning `None` on every failure so naming still falls back to the agent CLI.
  Delete the guest code: `start_guest_session`, `solve_hashcash`, `new_conversation_id`,
  the conversation-id alphabet, the hashcash constants and their tests. `sha2` stays (codex.rs
  uses it); **`ureq` stays** (`session_context.rs` uses it); update the `Cargo.toml` comment
  that describes them.
- Token: run the helper through the existing `naming::run_agent_reply(&powershell, &[...flags],
  None, encoded_script)` (it appends the last argument and captures stdout under
  `NAME_TIMEOUT`), where the flags are `-NoProfile -NonInteractive -ExecutionPolicy Bypass
  -EncodedCommand` and the argument is the script as UTF-16LE base64. `run_agent_reply` can't set
  environment, so prefix the script with `$env:PADE_MSALRUNTIME = '<dll path>'` (double any `'`).
  Put the script in `src-tauri/src/agents/copilot_token.ps1` and `include_str!` it.
- Find the DLL: `PADE_MSALRUNTIME` if set, else `%ProgramFiles%`, `%ProgramFiles(x86)%`,
  `%LOCALAPPDATA%\Programs` + `Git\mingw64\bin\msalruntime.dll`. Missing DLL or no signed-in
  personal account -> `None`.
- **Cache the token** (a process-wide `OnceLock<Mutex<...>>`, about 20 minutes, cleared when a
  chat fails): the dashboard re-summarizes every working session about every 30 seconds
  (`SUMMARY_CHECK_MS` in `boardPublisher.svelte.ts`), and a PowerShell start costs 1 to 2 seconds.
- **Mind the 50-a-day allowance.** `summary.rs` asks Copilot first, so an open dashboard
  with a few working agents can spend the day's messages in an hour; naming adds more. Once
  `remainingAllowance` hits 0, remember `resetAt` and skip Copilot until then (fall straight to the
  agent CLI). Consider also not asking Copilot for summaries at all, or only when no agent CLI
  is available: ask Avi.
- Each call creates a chat in the user's Copilot history ("Reply with ONLY the name...").
  Say so in `PRIVACY_POLICY.md` where Copilot/AI is mentioned.
- Update `ARCHITECTURE.md` (the `agents/copilot.rs` row says "anonymous guest chat",
  "Cloudflare Turnstile bot-check", "cross-platform"), the `naming.rs` and `summary.rs` module
  docs and the comment in `session_name`, and `docs/requirements.md` R1.9.4 (it says "not yet
  wired"; `docs/handoff-autoname-temp-projects.md` also describes the old plan).
- Tests (pade style, `expect`, no `unwrap`): a fake hub with `tungstenite::accept_hdr` on a
  local port that checks the URL has `access_token=` and the chat target and replies with a
  typed hint, then the answer in a type 2 frame; reply selection (last untyped bot text);
  the spent-allowance case. UpNext's `copilot.rs` tests are a template.
- Verify live, once (it costs one of the day's 50): `session_name` on a real transcript.
- Commits: `refactor`-free, one purpose each, e.g. `fix(agents): chat with Copilot through the
  copilot.com hub` then `docs: ...`. Push after each.

## The proven token helper (`copilot_token.ps1`, rename the env var to `PADE_MSALRUNTIME`)

```powershell
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Msal {
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Done(IntPtr result, IntPtr data);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Startup();
  [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Unicode)] delegate IntPtr Create(string clientId, string authority, out IntPtr parameters);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Unicode)] delegate IntPtr SetValue(IntPtr parameters, string value);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Unicode)] delegate IntPtr SetPair(IntPtr parameters, string key, string value);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Unicode)] delegate IntPtr SignIn(IntPtr parameters, string correlationId, Done done, IntPtr data, out IntPtr async);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Unicode)] delegate IntPtr GetToken(IntPtr result, StringBuilder buffer, ref int size);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr GetError(IntPtr result, out IntPtr error);

  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryW(string path);
  [DllImport("kernel32")] static extern IntPtr GetProcAddress(IntPtr module, string name);

  static T Fn<T>(IntPtr module, string name) where T : class {
    return Marshal.GetDelegateForFunctionPointer(GetProcAddress(module, name), typeof(T)) as T;
  }

  public static string Run(string dll) {
    IntPtr module = LoadLibraryW(dll);
    if (module == IntPtr.Zero) return "ERR cannot load " + dll;
    Fn<Startup>(module, "MSALRUNTIME_Startup")();
    IntPtr parameters;
    Fn<Create>(module, "MSALRUNTIME_CreateAuthParameters")("c0ab8ce9-e9a0-42e7-b064-33d422df41f1", "https://login.microsoftonline.com/consumers", out parameters);
    Fn<SetValue>(module, "MSALRUNTIME_SetRequestedScopes")(parameters, "https://substrate.office.com/sydney/v2/.default");
    Fn<SetValue>(module, "MSALRUNTIME_SetRedirectUri")(parameters, "https://login.microsoftonline.com/common/oauth2/nativeclient");
    Fn<SetPair>(module, "MSALRUNTIME_SetAdditionalParameter")(parameters, "msal_request_type", "consumer_passthrough");

    IntPtr result = IntPtr.Zero;
    var finished = new ManualResetEvent(false);
    Done done = (r, data) => { result = r; finished.Set(); };
    IntPtr async;
    if (Fn<SignIn>(module, "MSALRUNTIME_SignInSilentlyAsync")(parameters, Guid.NewGuid().ToString(), done, IntPtr.Zero, out async) != IntPtr.Zero) return "ERR the sign-in did not start";
    if (!finished.WaitOne(20000)) return "ERR the sign-in took more than 20 s";
    IntPtr error;
    Fn<GetError>(module, "MSALRUNTIME_GetError")(result, out error);
    if (error != IntPtr.Zero) return "ERR Windows is not signed in to a personal Microsoft account";
    int size = 0;
    Fn<GetToken>(module, "MSALRUNTIME_GetAccessToken")(result, null, ref size);
    var token = new StringBuilder(size);
    Fn<GetToken>(module, "MSALRUNTIME_GetAccessToken")(result, token, ref size);
    GC.KeepAlive(done);
    return token.ToString();
  }
}
'@
$out = [Msal]::Run($env:PADE_MSALRUNTIME)
if ($out.StartsWith('ERR ')) { [Console]::Error.WriteLine($out.Substring(4)); exit 1 }
[Console]::Out.Write($out)
```

Gotchas I hit: the `GetToken` delegate must be `CharSet.Unicode` or the `StringBuilder`
marshals as ANSI and the process dies with heap corruption (`0xC0000374`); the callback
delegate must stay alive (`GC.KeepAlive`); the native calling convention is `Cdecl`.

## References

- Working Rust port: `C:\repositories\third-party\upnext\src\llm\copilot.rs` (hub URL, call,
  reply and limit parsing, fake-hub tests) and `copilot_token.ps1`.
- How Edge's own page does it (captured over CDP with a throwaway Edge profile): same
  hub URL, a `ChallengeProof` Turnstile invocation sent before `chat`, token scope
  `https://substrate.office.com/sydney/v2/.default` for client `c0ab8ce9-...` brokered through
  copilot.com's app `4765445b-32c6-49b0-83e6-1d93765276ca`.
- Why the old guest route is gone: `C:\repositories\avi\any-stt\docs\protocol-copilot.md`
  ("Where the web app went", 2026-09-20) and `reverse-engineer-copliot\docs\`.
- Terms: Microsoft's Copilot Terms of Use say "Don't use tools or computer programs (like bots
  or scrapers) to access Copilot". This is a program using the chat service the page uses;
  Avi has chosen to go ahead, but keep it opt-in-ish and say so in the privacy/terms docs.
