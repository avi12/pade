// Saving a temp workspace as a real project, without a dead gap in its tab.
// The flow lives here (SoC); the shell's `WorkspaceScreen` lends it the session
// actions the shell owns.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { launchArgumentsFrom } from "@/lib/session/chats/chat-restore";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import { successorPrompt } from "@/lib/stores/agent/handoff/handoff-prompts";
import { startRunner } from "@/lib/stores/tasks/runners.svelte";
import type { Agent, AgentSession } from "@/lib/types/agent";
import { TaskGroup } from "@/lib/types/terminal";
import { ExistingFolder } from "@/lib/types/workspace";
import { settledValue } from "@/lib/util/async/settled";

const INSTALL_RUNNER_LABEL = "Install dependencies";

/** What the shell does on the save flow's behalf. */
interface SaveTempHost {
  /** The temp workspace being saved. */
  project: string;
  /** Every session open in it. */
  sessionIds: readonly string[];
  /** The session whose agent carries on in the saved project. */
  continuing: AgentSession | undefined;
  writeHandoffDoc: (session: AgentSession) => Promise<string | null>;
  /** Point the window at the saved project. */
  reroot: (path: string) => void;
  launch: (options: {
    agent: Agent;
    project: string;
    cwd: string;
    initialPrompt?: string;
    conversationId?: string;
    args?: string[];
  }) => void;
  /** Kill and detach these sessions as a deliberate close. */
  closeSessions: (ids: readonly string[]) => Promise<void>;
}

export async function saveTempWorkspace({
  name,
  root,
  isMerge = false,
  host
}: {
  name: string;
  root?: string;
  /** The folder already exists and the user agreed to fold the temp into it. */
  isMerge?: boolean;
  host: SaveTempHost;
}) {
  // 1. Have the live agent dump a handoff doc INTO THE TEMP first, so it rides
  //    along in the copy and the successor continues from it. A merge needs no
  //    doc: its agent resumes the very conversation, whose transcript moves.
  const { continuing } = host;
  const handoffDoc = continuing && !isMerge ? await host.writeHandoffDoc(continuing) : null;

  // 2. Copy the temp workspace (handoff doc included) into the saved root while
  //    its agent keeps running - a copy only READS files, so it never trips the
  //    watcher/cwd handle a rename does.
  const migration = await sendMessage(Command.WORKSPACE_SAVE_MIGRATE, {
    from: host.project,
    newName: name,
    root,
    ...(isMerge && {
      onExisting: ExistingFolder.enum.merge
    })
  });

  // 3. Re-root the window to the saved project, then start its agent in the
  //    SAME tab pointing at the new dir (launch replaces the panes), seeded to
  //    continue the handoff - or, for a merge, resuming the same conversation
  //    that now lives under the project (so `/resume` lists it there) - BEFORE
  //    tearing the temp session down, so the tab transitions straight to the
  //    successor with no dead gap. The old session is then killed and the temp
  //    deleted.
  host.reroot(migration.path);

  if (continuing) {
    host.launch({
      agent: continuing.agent,
      project: migration.path,
      cwd: migration.path,
      initialPrompt: handoffDoc ? successorPrompt(handoffDoc) : undefined,
      ...(isMerge && (await resumeOf({
        session: continuing,
        path: migration.path
      })))
    });
  }

  await host.closeSessions(host.sessionIds);
  // Separate folders, so the install doesn't wait out the temp's removal.
  await Promise.all([
    removeTemp(host.project),
    installDependencies({
      command: migration.install,
      path: migration.path
    })
  ]);
}

/** What reopens a session's own conversation in its new folder, whichever
 *  agent runs it: its pinned conversation id (Claude, Copilot) plus the resume
 *  arguments the backend finds for the others (Codex, OpenCode). */
async function resumeOf({ session, path }: {
  session: AgentSession;
  path: string;
}) {
  const resumeArguments = await settledValue({
    promise: sendMessage(Command.AGENT_RESUME_ARGS, {
      command: session.agent.command,
      cwd: path,
      conversationId: session.conversationId
    }),
    fallback: []
  });
  return {
    conversationId: session.conversationId,
    args: launchArgumentsFrom(resumeArguments)
  };
}

/** The project already lives on in its saved copy, so a temp that can't be
 *  deleted right now is simply left in place. */
async function removeTemp(path: string) {
  await Promise.allSettled([sendSettingsMessage(Command.WORKSPACE_DELETE, { path })]);
}

async function installDependencies({ command, path }: { command: string | null | undefined; path: string }) {
  if (!command) {
    return;
  }

  await startRunner({
    label: INSTALL_RUNNER_LABEL,
    kind: TaskGroup.shape.kind.enum.npm,
    command,
    cwd: path,
    project: path
  });
}
