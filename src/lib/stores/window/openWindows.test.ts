import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import type { WindowInfo } from "@/lib/types/window";

const backend = vi.hoisted(() => ({
  calls: new Array<string>(),
  answers: new Array<PromiseWithResolvers<WindowInfo[]>>(),
  changed: new Array<() => Promise<void>>(),
  isStopped: false
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    WINDOW_LIST: "window_list",
    WINDOW_REORDER: "window_reorder"
  },
  EventType: {
    WINDOWS_CHANGED: "windows://changed"
  },
  onMessage(_type: string, handler: () => Promise<void>) {
    backend.calls.push("listen");
    backend.changed.push(handler);
    return fakeSubscription(() => {
      backend.isStopped = true;
    });
  },
  async sendMessage(command: string) {
    backend.calls.push(command);

    if (command !== "window_list") {
      return;
    }

    const answer = Promise.withResolvers<WindowInfo[]>();
    backend.answers.push(answer);
    return await answer.promise;
  }
}));

const { createOpenWindows } = await import("@/lib/stores/window/openWindows.svelte");

function window(label: string) {
  return {
    label,
    path: `C:/projects/${label}`,
    isCurrent: false
  } satisfies WindowInfo;
}

async function flush() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  backend.calls.length = 0;
  backend.answers.length = 0;
  backend.changed.length = 0;
  backend.isStopped = false;
});

describe("open windows", () => {
  it("listens before the first read", async () => {
    const store = createOpenWindows();
    store.track();
    await flush();
    expect(backend.calls).toEqual(["listen", "window_list"]);
  });

  it("drops a list asked for before the latest change", async () => {
    const store = createOpenWindows();
    store.track();
    await flush();
    const changed = backend.changed[0]?.();
    await flush();
    backend.answers[0]?.resolve([window("first")]);
    await flush();
    expect(store.rows).toEqual([]);
    expect(backend.answers).toHaveLength(2);
    backend.answers[1]?.resolve([window("first"), window("second")]);
    await changed;
    await flush();
    expect(store.rows.map(row => row.label)).toEqual(["first", "second"]);
  });

  it("keeps the last-known rows when a read fails", async () => {
    const store = createOpenWindows();
    store.track();
    await flush();
    backend.answers[0]?.resolve([window("first")]);
    await flush();
    const changed = backend.changed[0]?.();
    await flush();
    backend.answers[1]?.reject(new Error("window list unavailable"));
    await changed;
    expect(store.rows.map(row => row.label)).toEqual(["first"]);
  });

  it("stops listening when the last tracker leaves, even before it was ready", () => {
    const store = createOpenWindows();
    const untrackFirst = store.track();
    const untrackSecond = store.track();
    untrackFirst();
    expect(backend.isStopped).toBe(false);
    untrackSecond();
    untrackSecond();
    expect(backend.isStopped).toBe(true);
  });
});
