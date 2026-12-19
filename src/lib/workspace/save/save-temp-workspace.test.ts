import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendSettingsMessage } from "@/lib/settings/settings-requests";
import { saveTempWorkspace } from "@/lib/workspace/save/save-temp-workspace";

const calls: string[] = [];

vi.mock("@/lib/settings/settings-requests", async () => {
  const { Command: commandNames } = await import("@/lib/ipc/messaging");
  return {
    sendSettingsMessage: vi.fn(async (command: string, data: { path: string }) => {
      if (command === commandNames.WORKSPACE_DELETE) {
        calls.push(`delete ${data.path}`);
        throw new Error("folder busy");
      }

      throw new Error(`unexpected command ${command}`);
    })
  };
});

vi.mock("@/lib/stores/tasks/runners.svelte", () => ({
  startRunner: vi.fn(async ({ command }: { command: string }) => {
    calls.push(`run ${command}`);
  })
}));

const TEMP = "C:/Users/Avi/AppData/Roaming/pade/workspaces/temp-1";
const SAVED = "C:/Projects/poll";

function host(install: string | null = null) {
  return {
    project: TEMP,
    saveCopy: vi.fn(async (target: object) => {
      calls.push(`copy ${JSON.stringify(target)}`);
      return {
        path: SAVED,
        install
      };
    })
  };
}

describe("saveTempWorkspace", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("copies through the relocator, then removes the temp", async () => {
    await saveTempWorkspace({
      name: "poll",
      host: host()
    });
    expect(calls).toEqual([
      `copy ${JSON.stringify({
        from: TEMP,
        newName: "poll"
      })}`,
      `delete ${TEMP}`
    ]);
  });

  it("asks to merge when the folder already exists", async () => {
    await saveTempWorkspace({
      name: "poll",
      isMerge: true,
      host: host()
    });
    expect(calls[0]).toBe(
      `copy ${JSON.stringify({
        from: TEMP,
        newName: "poll",
        onExisting: "merge"
      })}`
    );
  });

  it("installs dependencies when the saved project asks for it", async () => {
    await saveTempWorkspace({
      name: "poll",
      host: host("pnpm install")
    });
    expect(calls.at(-1)).toBe("run pnpm install");
  });

  it("starts the install without waiting for the temp to be removed", async () => {
    const removal: ((reason: Error) => void)[] = [];
    vi.mocked(sendSettingsMessage).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          removal.push(reject);
        })
    );
    const saving = saveTempWorkspace({
      name: "poll",
      host: host("pnpm install")
    });
    await vi.waitFor(() => expect(calls.at(-1)).toBe("run pnpm install"));
    removal[0](new Error("folder busy"));
    await saving;
  });
});
