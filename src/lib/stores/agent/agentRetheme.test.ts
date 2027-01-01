import { describe, expect, it, vi } from "vitest";

import type { AgentSession } from "@/lib/types/agent";

const bridge: {
  published: string[];
  resumeAnswers: (() => void)[];
  scheme: string;
} = vi.hoisted(() => ({
  published: [],
  resumeAnswers: [],
  scheme: "dark"
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_THEME_PUBLISH: "agent_theme_publish",
    AGENT_RESUME_ARGS: "agent_resume_args"
  },
  async sendMessage(command: string, payload: { scheme?: string }) {
    if (command === "agent_theme_publish") {
      bridge.published.push(payload.scheme ?? "");
      return null;
    }

    await new Promise<void>(resolve => {
      bridge.resumeAnswers.push(resolve);
    });
    return ["resume"];
  }
}));

vi.mock("@/lib/settings/prefs.svelte", () => ({
  appearance: {
    get terminalScheme() {
      return bridge.scheme;
    }
  }
}));

vi.mock("@/lib/stores/session/sessions.svelte", () => ({
  isSessionIdle: () => true,
  whenSessionIdle: async () => undefined
}));

vi.mock("@/lib/stores/ui/toast.svelte", () => ({
  showToast: () => undefined
}));

const { createAgentRetheme } = await import("@/lib/stores/agent/agentRetheme.svelte");

function codexSession(id: string) {
  const session: AgentSession = {
    id,
    project: "C:/project",
    agent: {
      id: "codex",
      label: "Codex",
      command: "codex",
      reordersBidi: false
    },
    modelChoice: {}
  };
  return session;
}

function setup(initial: AgentSession[]) {
  bridge.scheme = "dark";
  bridge.published = [];
  bridge.resumeAnswers = [];
  let sessions = initial;
  const restarted: string[][] = [];
  const retheme = createAgentRetheme({
    sessions: () => sessions,
    applyResumeArgs: () => undefined,
    async restartSessions(targets) {
      restarted.push(targets.map(target => target.id));
    }
  });
  retheme.recordSpawnSchemes();
  return {
    retheme,
    restarted,
    close(id: string) {
      sessions = sessions.filter(session => session.id !== id);
    }
  };
}

async function flip({ retheme, scheme }: { retheme: ReturnType<typeof createAgentRetheme>; scheme: string }) {
  bridge.scheme = scheme;
  retheme.followSchemeChange();
  await vi.waitFor(() => expect(bridge.published.at(-1)).toBe(scheme));
}

describe("createAgentRetheme", () => {
  it("never restarts a session closed while its resume args were fetched", async () => {
    const harness = setup([codexSession("a")]);
    const { retheme, restarted } = harness;
    await flip({
      retheme,
      scheme: "light"
    });
    await vi.waitFor(() => expect(bridge.resumeAnswers).toHaveLength(1));
    harness.close("a");
    bridge.resumeAnswers[0]();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(restarted).toEqual([]);
  });

  it("runs a flip and its flip back one after the other, publishing in order and restarting nothing stale", async () => {
    const { retheme, restarted } = setup([codexSession("b")]);
    await flip({
      retheme,
      scheme: "light"
    });
    await vi.waitFor(() => expect(bridge.resumeAnswers).toHaveLength(1));
    bridge.scheme = "dark";
    retheme.followSchemeChange();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(bridge.published).toEqual(["light"]);

    bridge.resumeAnswers[0]();
    await vi.waitFor(() => expect(bridge.published).toEqual(["light", "dark"]));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(bridge.resumeAnswers).toHaveLength(1);
    expect(restarted).toEqual([]);
  });

  it("restarts a stale session once however many passes overlap", async () => {
    const { retheme, restarted } = setup([codexSession("c")]);
    await flip({
      retheme,
      scheme: "light"
    });
    await vi.waitFor(() => expect(bridge.resumeAnswers).toHaveLength(1));
    bridge.resumeAnswers[0]();
    await vi.waitFor(() => expect(restarted).toEqual([["c"]]));

    bridge.scheme = "dark";
    retheme.followSchemeChange();
    bridge.scheme = "light";
    retheme.followSchemeChange();
    await vi.waitFor(() => expect(bridge.published).toEqual(["light", "light"]));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(restarted).toEqual([["c"]]);
  });
});
