import { beforeEach, describe, expect, it, vi } from "vitest";

import { defineTauriMessaging } from "@/lib/ipc/define-tauri-messaging";
import { z } from "@/lib/zod";

const WINDOW_LABEL = "main-window";

type Deliver = (received: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(call: { command: string; payload?: unknown }) => Promise<unknown>>(),
  listen: vi.fn<(subscription: { event: string; target: string; handler: Deliver }) => Promise<() => void>>()
}));

vi.mock("@/lib/ipc/tauri-ipc", () => ({
  invoke: mocks.invoke,
  listen: mocks.listen
}));
vi.mock("@/lib/ipc/platform", () => ({ windowLabel: () => WINDOW_LABEL }));

interface TestCommands {
  greet: (data: { name: string }) => string;
  ping: () => null;
}

interface TestEvents {
  tick: (data: { count: number }) => void;
}

const { sendMessage, onMessage } = defineTauriMessaging<TestCommands, TestEvents>({
  responseSchemas: {
    greet: z.string(),
    ping: z.null()
  },
  payloadSchemas: {
    tick: z.object({ count: z.number() })
  }
});

describe("defineTauriMessaging", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.listen.mockReset();
  });

  it("invokes the command with its argument object and parses the reply", async () => {
    mocks.invoke.mockResolvedValue("hello ada");

    await expect(sendMessage("greet", { name: "ada" })).resolves.toBe("hello ada");
    expect(mocks.invoke).toHaveBeenCalledWith({
      command: "greet",
      payload: {
        name: "ada"
      }
    });
  });

  it("invokes a no-argument command without an argument object", async () => {
    mocks.invoke.mockResolvedValue(null);

    await expect(sendMessage("ping")).resolves.toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith({
      command: "ping",
      payload: undefined
    });
  });

  it("rejects a reply that does not match the command's schema", async () => {
    mocks.invoke.mockResolvedValue(42);

    await expect(sendMessage("greet", { name: "ada" })).rejects.toThrow();
  });

  it("passes the backend's rejection through unchanged", async () => {
    mocks.invoke.mockRejectedValue("not a repository");

    await expect(sendMessage("greet", { name: "ada" })).rejects.toBe("not a repository");
  });

  it("listens scoped to this window and hands each parsed payload over", async () => {
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);
    const handler = vi.fn();

    const subscription = onMessage("tick", handler);
    await expect(subscription.ready()).resolves.toBe(subscription);
    const [listened] = mocks.listen.mock.calls[0] ?? [];
    expect(listened?.event).toBe("tick");
    expect(listened?.target).toBe(WINDOW_LABEL);
    const deliver = listened?.handler;

    deliver?.({
      payload: {
        count: 3
      }
    });
    expect(handler).toHaveBeenCalledWith({
      data: {
        count: 3
      }
    });
    expect(() =>
      deliver?.({
        payload: {
          count: "three"
        }
      })
    ).toThrow();
    subscription();
  });

  it("shares one listener between handlers and closes it when the last one stops", async () => {
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);
    const first = vi.fn();
    const second = vi.fn();

    const stopFirst = onMessage("tick", first);
    const stopSecond = onMessage("tick", second);
    await stopSecond.ready();
    expect(mocks.listen).toHaveBeenCalledTimes(1);
    mocks.listen.mock.calls[0]?.[0].handler({
      payload: {
        count: 1
      }
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stopFirst();
    await vi.waitFor(() => expect(unlisten).not.toHaveBeenCalled());
    stopSecond();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("stops a listener the backend had not confirmed yet", async () => {
    const unlisten = vi.fn();
    const confirmed = Promise.withResolvers<() => void>();
    mocks.listen.mockReturnValue(confirmed.promise);
    const handler = vi.fn();

    const stop = onMessage("tick", handler);
    stop();
    confirmed.resolve(unlisten);
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("keeps delivering to the other handlers when one throws", async () => {
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    mocks.listen.mockResolvedValue(vi.fn());
    const healthy = vi.fn();

    const stopBroken = onMessage("tick", () => {
      throw new Error("broken panel");
    });
    const stopHealthy = onMessage("tick", healthy);
    await stopHealthy.ready();
    mocks.listen.mock.calls[0]?.[0].handler({
      payload: {
        count: 2
      }
    });
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledTimes(1);
    stopBroken();
    stopHealthy();
    vi.unstubAllGlobals();
  });
});
