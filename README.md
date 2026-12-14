# pade-ide-bridge

Send text from an editor extension into the [PADE](https://github.com/avi12/pade) agent session that opened the
project, as if the user had typed it into the agent's terminal. Editor-neutral: it needs only the project folder, so
intellij-svelte, vscode-svelte and any other Node-hosted extension use the same client

```ts
import { findPadeSession, PadeSendStatus } from "pade-ide-bridge";

const session = await findPadeSession({ projectRoot: "C:/src/app" }); // undefined when PADE offers none
const result = await session?.send("Explain the selected function");
if (result?.status === PadeSendStatus.FAILED) console.error(result.message);
```

- PADE writes a discovery file per project it opened in an editor (`%LOCALAPPDATA%\pade\ide-bridge\*.json`, or
  `~/.pade/ide-bridge` elsewhere); the client takes the newest one for the folder whose PADE still runs. A live session
  is enough on its own: an editor that was already running never sees PADE's environment
- `send` speaks bridge protocol 1 over the named pipe the file names: `hello` with the file's token, one `submit`, and
  PADE's `delivered`, `sessionGone` or `failed` reply. Look the session up again before each send: PADE follows the
  user to another session and stops offering a closed one
- The text is cleaned first (line endings as `\n`, no control character but newline and tab) and may be 64 KiB at most.
  The token never leaves the module

The protocol's authority is PADE's `src-tauri/src/workspace/ide/bridge/` (`protocol.rs`, `discovery.rs`): this package
changes with it, in the same commit
