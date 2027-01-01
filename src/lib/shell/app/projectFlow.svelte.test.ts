import { beforeEach, describe, expect, it, vi } from "vitest";

import { enterProjectChats, joinProjectChats } from "@/lib/session/chats/project-entry";
import { openWorkspace } from "@/lib/settings/settings-requests";
import { createProjectFlow } from "@/lib/shell/app/projectFlow.svelte";

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    SETTINGS_GET: "settings_get",
    WINDOW_FOCUS_PROJECT: "window_focus_project",
    WORKSPACE_TEMP: "workspace_temp"
  },
  sendMessage: vi.fn(async () => false)
}));
vi.mock("@/lib/settings/settings-requests", () => ({
  openWorkspace: vi.fn(async () => undefined),
  sendSettingsMessage: vi.fn(async () => undefined)
}));
vi.mock("@/lib/settings/settings.svelte", () => ({
  settings: {
    projectAgents: {},
    defaultAgent: "claude"
  }
}));
vi.mock("@/lib/stores/session/sessionLabels.svelte", () => ({ setSessionLabel: vi.fn() }));
vi.mock("@/lib/stores/workspace/active-project/new-project-detection", () => ({ armNewProjectDetection: vi.fn() }));
vi.mock("@/lib/session/chats/project-entry", () => ({
  enterProjectChats: vi.fn(async () => undefined),
  joinProjectChats: vi.fn(async () => undefined)
}));

const PROJECT = "C:\\repositories\\pade";
const AGENT = {
  id: "claude",
  label: "Claude Code",
  command: "claude",
  reordersBidi: false
};

function fakeFlow() {
  const sessions: {
    id: string;
    project: string;
  }[] = [];
  const leave = { isInFlight: false };
  const flow = createProjectFlow({
    windowSessions: {
      activeProject: PROJECT,
      enter: vi.fn(),
      isOpen: () => false,
      launch: vi.fn(() => "fresh"),
      select: vi.fn(),
      get sessions() {
        return sessions.map(session => ({
          ...session,
          agent: AGENT
        }));
      }
    },
    repository: {
      clear: vi.fn(),
      load: vi.fn(async () => undefined)
    },
    screen: {
      clearPendingPrompt: vi.fn(),
      showWorkspace: vi.fn(async () => undefined),
      switchToPicker: vi.fn()
    },
    registry: {
      registry: {
        chats: [],
        activeChatByProject: {},
        lastProject: ""
      }
    },
    detection: {
      agents: [],
      bestAgent: AGENT
    },
    leave
  });
  return {
    flow,
    sessions,
    leave
  };
}

describe("createProjectFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("runs two overlapping opens one after the other, the second joining the first", async () => {
    const fake = fakeFlow();
    let finishEntry: (() => void) | undefined;
    vi.mocked(enterProjectChats).mockImplementationOnce(
      async () =>
        await new Promise<void>(resolve => {
          finishEntry = () => {
            fake.sessions.push({
              id: "a",
              project: PROJECT
            });
            resolve();
          };
        })
    );
    const first = fake.flow.openProject({ path: PROJECT });
    const second = fake.flow.openProject({ path: PROJECT });
    await vi.waitFor(() => expect(finishEntry).toBeDefined());
    expect(joinProjectChats).not.toHaveBeenCalled();
    finishEntry?.();
    await Promise.all([first, second]);
    expect(enterProjectChats).toHaveBeenCalledOnce();
    expect(joinProjectChats).toHaveBeenCalledOnce();
  });

  it("stops an open once a deliberate leave starts during its awaits", async () => {
    const fake = fakeFlow();
    vi.mocked(openWorkspace).mockImplementationOnce(async () => {
      fake.leave.isInFlight = true;
    });
    await fake.flow.openProject({ path: PROJECT });
    expect(enterProjectChats).not.toHaveBeenCalled();
    expect(joinProjectChats).not.toHaveBeenCalled();
  });
});
