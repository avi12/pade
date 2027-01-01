import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => {
  const bytes: string[] = [];
  return bytes;
});

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    PTY_WRITE: "pty_write"
  },
  async sendMessage(_command: string, { data }: { data: string }) {
    sent.push(data);
  }
}));

const { registerSessionWriter, withSessionInput, writeToSession } = await import("@/lib/terminal/pty/session-input");

function deferred() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    promise,
    release: resolve
  };
}

describe("session input owner", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("keeps a write out of the middle of another operation on the session", async () => {
    const gate = deferred();
    const chord = withSessionInput({
      id: "a",
      async operation(write) {
        await write("first");
        await gate.promise;
        await write("second");
      }
    });
    const stray = writeToSession({
      id: "a",
      data: "stray"
    });
    await vi.waitFor(() => expect(sent).toEqual(["first"]));
    gate.release();
    await Promise.all([chord, stray]);
    expect(sent).toEqual(["first", "second", "stray"]);
  });

  it("lets another session write while one is held", async () => {
    const gate = deferred();
    const held = withSessionInput({
      id: "a",
      async operation() {
        await gate.promise;
      }
    });
    await writeToSession({
      id: "b",
      data: "free"
    });
    expect(sent).toEqual(["free"]);
    gate.release();
    await held;
  });

  it("writes through the pane's writer once registered, and stops after unregistering", async () => {
    const paneBytes: string[] = [];
    const unregister = registerSessionWriter({
      id: "a",
      write: async data => paneBytes.push(data)
    });
    await writeToSession({
      id: "a",
      data: "via pane"
    });
    unregister();
    await writeToSession({
      id: "a",
      data: "direct"
    });
    expect(paneBytes).toEqual(["via pane"]);
    expect(sent).toEqual(["direct"]);
  });

  it("keeps a remounted pane's writer when the old one unregisters late", async () => {
    const paneBytes: string[] = [];
    const unregisterOld = registerSessionWriter({
      id: "a",
      async write() {}
    });
    registerSessionWriter({
      id: "a",
      write: async data => paneBytes.push(data)
    });
    unregisterOld();
    await writeToSession({
      id: "a",
      data: "kept"
    });
    expect(paneBytes).toEqual(["kept"]);
  });
});
