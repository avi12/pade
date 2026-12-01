// The editor-neutral entry: find the agent session PADE offers for a project folder, and send it text. Each editor
// framework only supplies the folder (its open project or workspace).
import { homedir } from "node:os";

import { findBridgeFile, isProcessAlive } from "./discovery.ts";
import type { PadeEnvironment } from "./discovery.ts";
import type { PadeSendResult } from "./result.ts";
import { sendToPade } from "./send.ts";

const WINDOWS = "win32";

/** An agent session in PADE that takes text from the editor. */
export interface PadeSession {
  /** PADE's agent id: `claude`, `codex`, `gemini`... */
  readonly agent: string;
  /** Types `text` into the session's composer and submits it, as if the user had typed it. */
  send(text: string): Promise<PadeSendResult>;
}

/** What `findPadeSession` looks for, and where. */
export interface PadeSessionQuery {
  /** The project folder the editor has open. */
  readonly projectRoot: string;
  /** Where to read PADE's discovery files from; this machine's by default. For tests. */
  readonly environment?: PadeEnvironment;
}

function machineEnvironment() {
  return {
    variables: process.env,
    home: homedir(),
    isWindows: process.platform === WINDOWS
  } satisfies PadeEnvironment;
}

/**
 * The PADE agent session offering `projectRoot`, when PADE opened the project in this editor and still runs. A live
 * session is enough on its own: an editor that was already running when PADE opened the project never sees PADE's
 * environment. Look it up again before each send: PADE follows the user to another session and stops offering a
 * closed one.
 *
 * @example
 * const session = await findPadeSession({ projectRoot: "C:/src/app" });
 * const result = await session?.send("Explain the selected function");
 */
export async function findPadeSession({ projectRoot, environment = machineEnvironment() }: PadeSessionQuery) {
  const file = await findBridgeFile({
    projectRoot,
    environment,
    isAlive: isProcessAlive
  });
  if (file === undefined) {
    return undefined;
  }

  return {
    agent: file.session.agent,
    send: text =>
      sendToPade({
        file,
        text,
        isWindows: environment.isWindows
      })
  } satisfies PadeSession;
}
