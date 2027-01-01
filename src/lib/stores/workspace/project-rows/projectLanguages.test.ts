import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";
import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import { Command, EventType } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { z } from "@/lib/zod";

const APP = "C:\\work\\app";
const API = "C:\\work\\api";
const WATCH_SETTLE_MS = 300;
const RECOUNT_SETTLE_MS = 1_500;
const LANGUAGES_ARGUMENTS = z.object({ paths: z.array(z.string()) });

type MessageHandler = (message: { data: unknown }) => void;

const mocks = vi.hoisted<{
  sendMessage: Mock<(command: Command, data?: unknown) => Promise<unknown>>;
  onMessage: Mock<(type: EventType, handler: MessageHandler) => MessageSubscription>;
}>(() => ({
  sendMessage: vi.fn(),
  onMessage: vi.fn()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: mocks.sendMessage,
  onMessage: mocks.onMessage
}));

function share(language: string) {
  return {
    language,
    kind: "web",
    perMille: 1000
  };
}

/** The store under test, fresh, plus a way to fire `languages://changed`. */
async function freshStore() {
  vi.resetModules();
  const handlers: MessageHandler[] = [];
  mocks.onMessage.mockImplementation((type, handler) => {
    if (type === EventType.LANGUAGES_CHANGED) {
      handlers.push(handler);
    }

    return fakeSubscription();
  });
  const store = await import("@/lib/stores/workspace/project-rows/projectLanguages.svelte");
  return {
    store,
    announceChange(path: string) {
      for (const handler of handlers) {
        handler({ data: path });
      }
    }
  };
}

function watchedPaths() {
  return mocks.sendMessage.mock.calls
    .filter(([command]) => command === Command.WATCH_LANGUAGES)
    .map(([, data]) => data);
}

describe("followProjects", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.sendMessage.mockReset();
    mocks.onMessage.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("watches every followed project once the list settles", async () => {
    mocks.sendMessage.mockResolvedValue({});
    const { store } = await freshStore();

    store.followProjects({
      paths: [APP, API],
      async onchange() {}
    });
    await vi.advanceTimersByTimeAsync(WATCH_SETTLE_MS);

    expect(watchedPaths()).toEqual([{ paths: [APP, API] }]);
  });

  it("tells the window which followed project's mix moved after a change settles", async () => {
    let apiLanguage = "TypeScript";
    mocks.sendMessage.mockImplementation(async (command, data) => {
      if (command !== Command.IDE_PROJECT_LANGUAGES) {
        return undefined;
      }

      const { paths } = LANGUAGES_ARGUMENTS.parse(data);
      return Object.fromEntries(paths.map(path => [path, [share(path === API ? apiLanguage : "Rust")]]));
    });
    const fresh = await freshStore();
    const { store } = fresh;
    const onchange = vi.fn(async () => undefined);
    store.followProjects({
      paths: [APP, API],
      onchange
    });
    await vi.advanceTimersByTimeAsync(WATCH_SETTLE_MS);

    apiLanguage = "Go";
    fresh.announceChange(API);
    fresh.announceChange(API);
    await vi.advanceTimersByTimeAsync(RECOUNT_SETTLE_MS);

    expect(onchange).toHaveBeenCalledTimes(1);
    expect(onchange).toHaveBeenCalledWith(API);
    expect(store.projectLanguageShares(API)).toEqual([share("Go")]);
  });

  it("runs one recount per project at a time, so a mix moves once", async () => {
    let apiLanguage = "TypeScript";
    const slowCounts: PromiseWithResolvers<void>[] = [];
    let isSlow = false;
    mocks.sendMessage.mockImplementation(async (command, data) => {
      if (command !== Command.IDE_PROJECT_LANGUAGES) {
        return undefined;
      }

      if (isSlow) {
        const gate = Promise.withResolvers<void>();
        slowCounts.push(gate);
        await gate.promise;
      }

      const { paths } = LANGUAGES_ARGUMENTS.parse(data);
      return Object.fromEntries(paths.map(path => [path, [share(apiLanguage)]]));
    });
    const fresh = await freshStore();
    const onchange = vi.fn(async () => undefined);
    fresh.store.followProjects({
      paths: [API],
      onchange
    });
    await vi.advanceTimersByTimeAsync(WATCH_SETTLE_MS);

    isSlow = true;
    apiLanguage = "Go";
    fresh.announceChange(API);
    await vi.advanceTimersByTimeAsync(RECOUNT_SETTLE_MS);
    fresh.announceChange(API);
    await vi.advanceTimersByTimeAsync(RECOUNT_SETTLE_MS);
    while (slowCounts.length > 0) {
      slowCounts.shift()?.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(onchange).toHaveBeenCalledTimes(1);
  });

  it("subscribes again after the backend refused the listener", async () => {
    mocks.sendMessage.mockResolvedValue({});
    const fresh = await freshStore();
    const stop = vi.fn();
    mocks.onMessage.mockReturnValueOnce(
      Object.assign(stop, {
        async ready() {
          throw new Error("refused");
        }
      })
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    fresh.store.followProjects({
      paths: [APP],
      async onchange() {}
    });
    await vi.advanceTimersByTimeAsync(0);
    fresh.store.followProjects({
      paths: [APP],
      async onchange() {}
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(mocks.onMessage.mock.calls.filter(([type]) => type === EventType.LANGUAGES_CHANGED)).toHaveLength(2);
  });
});
