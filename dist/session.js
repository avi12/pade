// The editor-neutral entry: find the agent session PADE offers for a project folder, and send it text. Each editor
// framework only supplies the folder (its open project or workspace).
import { homedir } from "node:os";
import { findBridgeFile, isProcessAlive } from "./discovery.js";
import { sendToPade } from "./send.js";
const WINDOWS = "win32";
function machineEnvironment() {
    return {
        variables: process.env,
        home: homedir(),
        isWindows: process.platform === WINDOWS
    };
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
export async function findPadeSession({ projectRoot, environment = machineEnvironment() }) {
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
        send: text => sendToPade({
            file,
            text,
            isWindows: environment.isWindows
        })
    };
}
