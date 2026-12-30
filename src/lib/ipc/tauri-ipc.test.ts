import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invoke, listen } from "@/lib/ipc/tauri-ipc";
import { z } from "@/lib/zod";

const mocks = vi.hoisted(() => ({
  tauriInvoke: vi.fn(),
  tauriListen: vi.fn()
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.tauriInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.tauriListen }));

/** What the page asks the event plugin when it listens. */
const Subscription = z.object({ handler: z.number() });

const LISTENER_ID = 7;
const EVENT_ID = 41;

interface SentMessage {
  cmd: string;
  callback: number;
  error: number;
  payload: unknown;
}

/** A stand-in for Tauri's bridge: the callback map Rust answers through, and
 *  the messages the page sent. */
function fakeBridge() {
  const callbacks = new Map<number, (data: unknown) => void>();
  const sent: SentMessage[] = [];
  return {
    callbacks,
    sent,
    ipc(message: SentMessage) {
      sent.push(message);
    },
    /** Rust answering the latest message. */
    reply(value: unknown) {
      const message = sent.at(-1);
      callbacks.get(message?.callback ?? -1)?.(value);
    },
    fail(reason: unknown) {
      const message = sent.at(-1);
      callbacks.get(message?.error ?? -1)?.(reason);
    }
  };
}

/** Draws `first` from the random source once, then counts up from `first + 1`. */
function drawFrom(first: number) {
  let next = first;
  vi.spyOn(crypto, "getRandomValues").mockImplementation(array => {
    if (array instanceof Uint32Array) {
      array[0] = next;
      next += 1;
    }

    return array;
  });
}

describe("tauri-ipc", () => {
  let bridge = fakeBridge();

  beforeEach(() => {
    bridge = fakeBridge();
    vi.stubGlobal("__TAURI_INTERNALS__", bridge);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("never draws an id a live callback holds, so a reply cannot evict a listener", async () => {
    const listener = vi.fn();
    bridge.callbacks.set(LISTENER_ID, listener);
    drawFrom(LISTENER_ID);

    const call = invoke({
      command: "pty_write",
      payload: {
        id: "a"
      }
    });
    const [message] = bridge.sent;
    expect(message?.callback).not.toBe(LISTENER_ID);
    expect(message?.error).not.toBe(LISTENER_ID);

    bridge.reply(null);
    await expect(call).resolves.toBeNull();
    expect(bridge.callbacks.get(LISTENER_ID)).toBe(listener);
    expect(bridge.callbacks.size).toBe(1);
  });

  it("rejects with the backend's reason and frees both answer ids", async () => {
    const call = invoke({ command: "greet" });
    expect(bridge.sent[0]?.payload).toEqual({});

    bridge.fail("not a repository");
    await expect(call).rejects.toBe("not a repository");
    expect(bridge.callbacks.size).toBe(0);
  });

  it("listens for a window's events and stops on unlisten", async () => {
    const handler = vi.fn();
    const listening = listen({
      event: "pty://data",
      target: "main",
      handler
    });
    const [subscription] = bridge.sent;
    expect(subscription?.cmd).toBe("plugin:event|listen");
    expect(subscription?.payload).toMatchObject({
      event: "pty://data",
      target: {
        kind: "AnyLabel",
        label: "main"
      }
    });
    bridge.reply(EVENT_ID);
    const unlisten = await listening;

    const { handler: handlerId } = Subscription.parse(subscription?.payload);
    bridge.callbacks.get(handlerId)?.({ payload: "chunk" });
    expect(handler).toHaveBeenCalledWith({ payload: "chunk" });

    const stopping = unlisten();
    expect(bridge.callbacks.has(handlerId)).toBe(false);
    expect(bridge.sent.at(-1)).toMatchObject({
      cmd: "plugin:event|unlisten",
      payload: {
        event: "pty://data",
        eventId: EVENT_ID
      }
    });
    bridge.reply(null);
    await stopping;
  });

  it("frees the handler's id when Rust refuses the subscription", async () => {
    const listening = listen({
      event: "pty://data",
      target: "main",
      handler: vi.fn()
    });
    bridge.fail("no such window");

    await expect(listening).rejects.toBe("no such window");
    expect(bridge.callbacks.size).toBe(0);
  });

  it("falls back to Tauri's own calls on a bridge it cannot drive", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    mocks.tauriInvoke.mockResolvedValue("hi");

    await expect(invoke({ command: "greet" })).resolves.toBe("hi");
    expect(mocks.tauriInvoke).toHaveBeenCalledWith("greet", undefined);
  });
});
