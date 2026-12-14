import type { PadeEnvironment } from "./discovery.ts";
import type { PadeSendResult } from "./result.ts";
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
export declare function findPadeSession({ projectRoot, environment }: PadeSessionQuery): Promise<{
    agent: string;
    send: (text: string) => Promise<{
        status: "failed";
        message: string;
    } | {
        status: "delivered" | "sessionGone";
    }>;
} | undefined>;
