// Saving a temp workspace as a real project. The interrupt, the rewire of every
// agent's memory and the resume of each session's own conversation are the
// relocator's (the same flow as a move); this adds what only a save does: the
// merge into a folder that exists, the temp's removal and the dependency install.

import { Command } from "@/lib/ipc/messaging";
import type { CommandProtocolMap } from "@/lib/ipc/messaging";
import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import { startRunner } from "@/lib/stores/tasks/runners.svelte";
import { TaskGroup } from "@/lib/types/terminal";
import { ExistingFolder } from "@/lib/types/workspace";

const INSTALL_RUNNER_LABEL = "Install dependencies";

/** What the shell does on the save flow's behalf. */
interface SaveTempHost {
  /** The temp workspace being saved. */
  project: string;
  /** Copy it to its new folder, resuming every live session there. */
  saveCopy: (target: Parameters<CommandProtocolMap[typeof Command.WORKSPACE_SAVE_MIGRATE]>[0]) => Promise<{
    path: string;
    install: string | null;
  }>;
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
  const migration = await host.saveCopy({
    from: host.project,
    newName: name,
    root,
    ...(isMerge && {
      onExisting: ExistingFolder.enum.merge
    })
  });

  // Separate folders, so the install doesn't wait out the temp's removal.
  await Promise.all([
    removeTemp(host.project),
    installDependencies({
      command: migration.install,
      path: migration.path
    })
  ]);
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
