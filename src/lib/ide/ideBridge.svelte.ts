// The window's side of the IDE bridge (src-tauri `workspace/ide/bridge`). A
// folder opened in an editor publishes this window's agent session for it, so a
// change request the editor sends is typed into that session as if typed here.
// Only folders opened from PADE are published, also after a relaunch; the
// published session follows the one in front, and the folder is withdrawn once
// it has none.

import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import { deliverIdeBridgeSubmit } from "@/lib/ide/ide-bridge-delivery";
import { loadOpenedFolders, rememberOpenedFolder } from "@/lib/ide/opened-folders";
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import type { WindowSessions } from "@/lib/shell/sessions/windowSessions.svelte";
import { isCodingAgentSession } from "@/lib/types/agent";
import type { AgentSession } from "@/lib/types/agent";
import type { IdeBridgeDelivery } from "@/lib/types/editor";
import { createSerialQueue } from "@/lib/util/async/serial-queue";
import { normalizePath } from "@/lib/util/paths";

/** The folders opened in an editor, in this launch or an earlier one, by their
 *  normalized path, as the editor was given them. */
const openedFolders = new SvelteMap(loadOpenedFolders().map(folder => [normalizePath(folder), folder]));
/** The session each opened folder is published with, by normalized path - as
 *  the backend holds it: written only once a publish or withdrawal succeeded. */
const publishedSessions = new SvelteMap<string, string>();
/** What the bridge reads of the window's sessions. */
type FollowedSessions = Pick<WindowSessions, "sessions" | "activeSession">;

let followed: FollowedSessions | undefined;

function folderOf(session: AgentSession) {
  return session.cwd ?? session.project;
}

/** The session an editor on `folder` sends to: the one in front when it works
 *  there, else the one already published, else the first. Sessions running in
 *  the folder itself come before those of the project it belongs to. */
function sessionFor(folder: string) {
  const key = normalizePath(folder);
  const agentSessions = (followed?.sessions ?? []).filter(session => isCodingAgentSession(session));
  const inFolder = agentSessions.filter(session => normalizePath(folderOf(session)) === key);
  const candidates =
    inFolder.length > 0 ? inFolder : agentSessions.filter(session => normalizePath(session.project) === key);
  const active = followed?.activeSession;
  if (active && candidates.includes(active)) {
    return active;
  }

  const published = untrack(() => publishedSessions.get(key));
  return candidates.find(session => session.id === published) ?? candidates[0];
}

interface FolderChoice {
  folder: string;
  session: AgentSession | undefined;
}

async function publish({ folder, session }: { folder: string; session: AgentSession }) {
  try {
    await sendMessage(Command.IDE_BRIDGE_PUBLISH, {
      project: folder,
      session: {
        id: session.id,
        agent: session.agent.id,
        conversationId: session.conversationId ?? null
      }
    });
  } catch (error) {
    // The backend still holds the earlier session, so the entry keeps it too.
    console.warn("pade: could not offer the session to the editor", error);
    return;
  }

  publishedSessions.set(normalizePath(folder), session.id);
}

async function withdraw({ folder, sessionId }: { folder: string; sessionId: string }) {
  try {
    await sendMessage(Command.IDE_BRIDGE_WITHDRAW, {
      project: folder,
      sessionId
    });
  } catch (error) {
    console.warn("pade: could not withdraw the session from the editor", error);
    return;
  }

  publishedSessions.delete(normalizePath(folder));
}

/** Publish `session` for `folder`, or withdraw the folder when it has none -
 *  only when that changes what is published. */
async function syncFolder({ folder, session }: FolderChoice) {
  const published = publishedSessions.get(normalizePath(folder));
  if (session?.id === published) {
    return;
  }

  if (session) {
    await publish({
      folder,
      session
    });
    return;
  }

  if (published !== undefined) {
    await withdraw({
      folder,
      sessionId: published
    });
  }
}

/** Folder syncs run one at a time, so publishes and withdrawals reach the app
 *  in the order they were decided. The folders within one sync are distinct,
 *  so theirs go out together. */
const enqueueSync = createSerialQueue();

function queueSync(choices: readonly FolderChoice[]) {
  return enqueueSync(async () => {
    await Promise.all(choices.map(syncFolder));
  });
}

async function answer({ requestId, outcome }: { requestId: number; outcome: IdeBridgeDelivery }) {
  try {
    await sendMessage(Command.IDE_BRIDGE_ANSWER, {
      requestId,
      outcome
    });
  } catch (error) {
    console.warn("pade: could not tell the editor how its change request went", error);
  }
}

/** Offer `folder`'s agent session to the editor about to open it - await it
 *  before every open, so the editor finds the bridge on its first look. */
export async function publishIdeBridge(folder: string) {
  openedFolders.set(normalizePath(folder), folder);
  rememberOpenedFolder(folder);
  await queueSync([
    {
      folder,
      session: sessionFor(folder)
    }
  ]);
}

/** Keep this window's published sessions following `windowSessions`, and type
 *  the change requests editors send into them. Call once, from the shell. */
export function followIdeBridge(windowSessions: FollowedSessions) {
  followed = windowSessions;

  $effect(() => {
    const choices = [...openedFolders.values()].map(folder => ({
      folder,
      session: sessionFor(folder)
    }));
    queueMicrotask(async () => await queueSync(choices));
  });

  $effect(() =>
    onMessage(EventType.IDE_BRIDGE_SUBMIT, async ({ data: submit }) => {
      const outcome = await deliverIdeBridgeSubmit({
        sessions: windowSessions.sessions,
        submit,
        receivedAt: Date.now()
      });
      await answer({
        requestId: submit.requestId,
        outcome
      });
    })
  );
}
