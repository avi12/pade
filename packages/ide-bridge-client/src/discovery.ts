// PADE's discovery files: one per project PADE opened in an editor, `<PADE data folder>/ide-bridge/<key>.json`, kept
// while the session is offered and deleted when PADE closes it. PADE's `workspace/ide/bridge/discovery.rs` writes them.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { nodeErrorCode } from "./errors.ts";
import { BRIDGE_PROTOCOL_VERSION, isBridgeEndpoint } from "./wire.ts";

const BRIDGE_FOLDER = "ide-bridge";
const JSON_EXTENSION = ".json";
const WINDOWS_DATA_PARENT = "LOCALAPPDATA";
const WINDOWS_DATA_FOLDER = "pade";
const UNIX_DATA_FOLDER = ".pade";
const NO_SUCH_PROCESS = "ESRCH";
const MISSING_FILE = "ENOENT";

const bridgeFileSchema = z.object({
  protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION),
  projectRoot: z.string().min(1),
  endpoint: z.string().min(1),
  token: z.string().min(1),
  processId: z.int().positive(),
  session: z.object({
    id: z.string().min(1),
    agent: z.string().min(1)
  }),
  updatedAt: z.int()
});

/** One discovery file: the project, the endpoint and token to reach PADE, and the session it offers. */
export type BridgeFile = z.infer<typeof bridgeFileSchema>;

/** Where the machine's environment puts what the discovery needs; a parameter so tests use a folder of their own. */
export interface PadeEnvironment {
  readonly variables: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly isWindows: boolean;
}

/** The folder of the discovery files, or `undefined` on a Windows machine without a local app data folder. */
export function bridgeDirectory({ variables, home, isWindows }: PadeEnvironment) {
  if (!isWindows) {
    return path.join(home, UNIX_DATA_FOLDER, BRIDGE_FOLDER);
  }

  const localAppData = variables[WINDOWS_DATA_PARENT];
  return localAppData === undefined ? undefined : path.join(localAppData, WINDOWS_DATA_FOLDER, BRIDGE_FOLDER);
}

/** One spelling of a folder, so `C:\src\app\` and `c:/src/app` match where the file system ignores case. */
function comparablePath({ folder, isWindows }: { folder: string; isWindows: boolean }) {
  const resolved = path.resolve(folder);
  return isWindows ? resolved.toLowerCase() : resolved;
}

/** Whether the process still runs: a signal 0 checks without touching it, and a denied one still exists. */
export function isProcessAlive(processId: number) {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return nodeErrorCode(error) !== NO_SUCH_PROCESS;
  }
}

/** The discovery file, or `undefined` for one PADE is deleting or writing just now, or that is not one. */
async function readBridgeFile(file: string) {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    const parsed = bridgeFileSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The names in `directory`; none when PADE never offered a project on this machine. */
async function listNames(directory: string) {
  try {
    return await readdir(directory);
  } catch (error) {
    const isMissing = nodeErrorCode(error) === MISSING_FILE;
    if (isMissing) {
      return [];
    }

    throw error;
  }
}

async function readBridgeFiles(directory: string) {
  const names = (await listNames(directory)).filter(name => name.endsWith(JSON_EXTENSION));
  const files = await Promise.all(names.map(name => readBridgeFile(path.join(directory, name))));
  return files.filter(file => file !== undefined);
}

/**
 * The discovery file PADE keeps for `projectRoot`, when a running PADE offers it: the newest one whose PADE still runs.
 * A live bridge is enough on its own: PADE publishes only a project it opened in an editor, and an IDE that was already
 * running when PADE asked it to open the project never sees PADE's environment.
 */
export async function findBridgeFile({
  projectRoot,
  environment,
  isAlive
}: {
  projectRoot: string;
  environment: PadeEnvironment;
  isAlive: (processId: number) => boolean;
}) {
  const directory = bridgeDirectory(environment);
  if (directory === undefined) {
    return undefined;
  }

  const { isWindows } = environment;
  const project = comparablePath({
    folder: projectRoot,
    isWindows
  });
  const candidates = (await readBridgeFiles(directory)).filter(file => {
    const isProject =
      comparablePath({
        folder: file.projectRoot,
        isWindows
      }) === project;
    const isPadeEndpoint = isBridgeEndpoint({
      endpoint: file.endpoint,
      isWindows
    });
    return isProject && isPadeEndpoint && isAlive(file.processId);
  });
  return candidates.toSorted((left, right) => right.updatedAt - left.updatedAt).at(0);
}
