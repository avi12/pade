import { describe, expect, it, vi } from "vitest";

import { AgentId } from "@/lib/agent/agent-id";
import {
  colorSchemeReport,
  createColorSchemeRelay,
  enablesColorSchemeNotifications
} from "@/lib/terminal/theme/terminal-color-scheme";

describe("colorSchemeReport", () => {
  it("reports dark and light through the DEC 2031 status channel", () => {
    expect(colorSchemeReport("dark")).toBe("\x1b[?997;1n");
    expect(colorSchemeReport("light")).toBe("\x1b[?997;2n");
  });

  it("recognises a TUI enabling live color-scheme notifications", () => {
    expect(enablesColorSchemeNotifications("before\x1b[?2031hafter")).toBe(true);
    expect(enablesColorSchemeNotifications("\x1b[?2031l")).toBe(false);
  });
});

function relayFor(agentId: string) {
  const report = vi.fn(async () => {});
  const relay = createColorSchemeRelay({
    agentId: () => agentId,
    report
  });
  return {
    relay,
    report
  };
}

// The relay sends its report in a microtask; let the ones queued so far run.
async function flushMicrotasks() {
  await new Promise<void>(resolve => queueMicrotask(resolve));
}

describe("createColorSchemeRelay", () => {
  it("reports once when the handshake arrives split across two chunks", async () => {
    const { relay, report } = relayFor(AgentId.CODEX);
    relay.observe("output\x1b[?20");
    await flushMicrotasks();
    expect(report).not.toHaveBeenCalled();

    relay.observe("31h more");
    relay.observe("\x1b[?2031h");
    await flushMicrotasks();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("relays a palette change only once the agent subscribed", async () => {
    const { relay, report } = relayFor(AgentId.CODEX);
    relay.relayChange();
    await flushMicrotasks();
    expect(report).not.toHaveBeenCalled();

    relay.observe("\x1b[?2031h");
    relay.relayChange();
    await flushMicrotasks();
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("reports to a known subscriber without a handshake, exactly once", async () => {
    const { relay, report } = relayFor(AgentId.CLAUDE);
    await relay.reportToSubscribedAgent();
    await relay.reportToSubscribedAgent();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("leaves an agent that never subscribes alone", async () => {
    const { relay, report } = relayFor(AgentId.CODEX);
    await relay.reportToSubscribedAgent();
    expect(report).not.toHaveBeenCalled();
  });
});
