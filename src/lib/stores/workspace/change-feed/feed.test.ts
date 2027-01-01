import { beforeEach, describe, expect, it, vi } from "vitest";

import { FEED_BATCH_MS } from "@/lib/feed/watch/feed-batch";
import { fakeSubscription } from "@/lib/ipc/fake-subscription";
import { Command, EventType } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import { setFrontProjectSource } from "@/lib/stores/workspace/active-project/frontProject.svelte";
import { feedStore, keepFeedsOf } from "@/lib/stores/workspace/change-feed/feed.svelte";
import { ChangeKind } from "@/lib/types/feed";
import type { ChangeEvent } from "@/lib/types/feed";

const FRONT = "C:/repositories/avi/pade";
const BEHIND = "C:/repositories/avi/youtube-time-manager";

const handlers = vi.hoisted(() => new Map<string, (message: { data: unknown }) => unknown>());
const ignoredPaths = vi.hoisted(() => {
  const value: string[] = [];
  /** Runs while the backend is still answering. */
  const whileAsked: (() => void)[] = [];
  /** Answers handed out in order before `value`, to resolve them out of order. */
  const pending: Promise<string[]>[] = [];
  return {
    value,
    whileAsked,
    pending
  };
});
const gitignore = vi.hoisted(() => ({ isPresent: false }));

vi.stubGlobal("addEventListener", vi.fn());
vi.stubGlobal("removeEventListener", vi.fn());

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async (command: string) => {
      if (command === messaging.Command.FEED_IGNORED) {
        for (const happen of ignoredPaths.whileAsked.splice(0)) {
          happen();
        }

        return ignoredPaths.pending.shift() ?? ignoredPaths.value;
      }

      if (command === messaging.Command.WATCH_STATUS) {
        return {
          root: null,
          armedAt: null,
          surfaced: 0,
          ignored: 0,
          hasGitignore: gitignore.isPresent
        };
      }

      throw new Error("no backend in tests");
    }),
    onMessage: vi.fn((event: string, handler: (message: { data: unknown }) => unknown) => {
      handlers.set(event, handler);
      return fakeSubscription(() => handlers.delete(event));
    })
  };
});

let front = FRONT;

function change({ root, name }: { root: string; name: string }) {
  return {
    id: `${root}-${name}`,
    root,
    path: `${root}/src/${name}`,
    kind: ChangeKind.enum.modified,
    added: 1,
    removed: 0,
    summary: "",
    ts: 0,
    isIgnored: false
  } satisfies ChangeEvent;
}

async function land(event: ChangeEvent) {
  await vi.waitFor(() => expect(handlers.has(EventType.FEED_CHANGE)).toBe(true));
  handlers.get(EventType.FEED_CHANGE)?.({ data: event });
  await vi.advanceTimersByTimeAsync(FEED_BATCH_MS);
}

function shownIds() {
  return feedStore.events.map(event => event.id);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  front = FRONT;
  setFrontProjectSource(() => front);
  keepFeedsOf([]);
});

describe("feed per project", () => {
  it("files each change under the project its event names and shows the front one's", async () => {
    keepFeedsOf([FRONT, BEHIND]);
    await land(
      change({
        root: BEHIND,
        name: "behind.ts"
      })
    );
    await land(
      change({
        root: FRONT,
        name: "front.ts"
      })
    );

    expect(shownIds()).toEqual([`${FRONT}-front.ts`]);

    front = BEHIND;
    expect(shownIds()).toEqual([`${BEHIND}-behind.ts`]);
  });

  it("ignores a change for a project the window does not hold, and editor scratch", async () => {
    keepFeedsOf([FRONT]);
    await land(
      change({
        root: BEHIND,
        name: "stray.ts"
      })
    );
    await land(
      change({
        root: FRONT,
        name: "main.ts.tmp.123"
      })
    );

    expect(shownIds()).toEqual([]);
  });

  it("drops the feed of a project the window no longer holds", async () => {
    keepFeedsOf([FRONT, BEHIND]);
    await land(
      change({
        root: BEHIND,
        name: "behind.ts"
      })
    );

    keepFeedsOf([FRONT]);
    keepFeedsOf([FRONT, BEHIND]);
    front = BEHIND;

    expect(shownIds()).toEqual([]);
  });

  it("re-marks only the project whose ignore rules changed", async () => {
    keepFeedsOf([FRONT, BEHIND]);
    const frontChange = change({
      root: FRONT,
      name: "generated.ts"
    });
    const behindChange = change({
      root: BEHIND,
      name: "generated.ts"
    });
    await land(frontChange);
    await land(behindChange);
    ignoredPaths.value = [frontChange.path, behindChange.path];

    await handlers.get(EventType.FEED_IGNORE_CHANGED)?.({
      data: {
        root: BEHIND
      }
    });

    expect(feedStore.events.map(event => event.isIgnored)).toEqual([false]);
    front = BEHIND;
    expect(feedStore.events.map(event => event.isIgnored)).toEqual([true]);

    ignoredPaths.value = [];
    await handlers.get(EventType.FEED_IGNORE_CHANGED)?.({
      data: {
        root: BEHIND
      }
    });
    expect(shownIds()).toEqual([behindChange.id]);
    expect(feedStore.events.map(event => event.isIgnored)).toEqual([false]);
  });

  it("keeps the mark of a change that lands while the rules are re-asked", async () => {
    keepFeedsOf([FRONT]);
    await land(
      change({
        root: FRONT,
        name: "earlier.ts"
      })
    );
    const late = {
      ...change({
        root: FRONT,
        name: "late.log"
      }),
      isIgnored: true
    };
    ignoredPaths.value = [];
    ignoredPaths.whileAsked.push(() => handlers.get(EventType.FEED_CHANGE)?.({ data: late }));

    await handlers.get(EventType.FEED_IGNORE_CHANGED)?.({
      data: {
        root: FRONT
      }
    });

    await vi.advanceTimersByTimeAsync(FEED_BATCH_MS);

    expect(feedStore.events.find(event => event.id === late.id)?.isIgnored).toBe(true);
  });

  it("keeps the newest ignore answer when an older one resolves late", async () => {
    keepFeedsOf([FRONT]);
    const generated = change({
      root: FRONT,
      name: "generated.ts"
    });
    await land(generated);
    const older = Promise.withResolvers<string[]>();
    const newer = Promise.withResolvers<string[]>();
    ignoredPaths.pending.push(older.promise, newer.promise);
    const announce = handlers.get(EventType.FEED_IGNORE_CHANGED);

    const olderRemark = announce?.({
      data: {
        root: FRONT
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    const newerRemark = announce?.({
      data: {
        root: FRONT
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    newer.resolve([generated.path]);
    await newerRemark;
    older.resolve([]);
    await olderRemark;

    expect(feedStore.events.map(event => event.isIgnored)).toEqual([true]);
  });

  it("offers the ignored switch only while the project has a .gitignore", async () => {
    keepFeedsOf([FRONT]);
    expect(feedStore.hasGitignore).toBe(false);

    gitignore.isPresent = true;
    await handlers.get(EventType.FEED_IGNORE_CHANGED)?.({
      data: {
        root: FRONT
      }
    });
    expect(feedStore.hasGitignore).toBe(true);

    gitignore.isPresent = false;
    await handlers.get(EventType.FEED_IGNORE_CHANGED)?.({
      data: {
        root: FRONT
      }
    });
    expect(feedStore.hasGitignore).toBe(false);
  });

  it("asks the watch status of each newly held project by its own root", async () => {
    const { sendMessage } = await import("@/lib/ipc/messaging");
    keepFeedsOf([FRONT, BEHIND]);
    // Each held project learns its live watch in a microtask of its own.
    await new Promise<void>(resolve => queueMicrotask(resolve));

    expect(sendMessage).toHaveBeenCalledWith(Command.WATCH_STATUS, { root: FRONT });
    expect(sendMessage).toHaveBeenCalledWith(Command.WATCH_STATUS, { root: BEHIND });
  });
});

describe("feed subscription", () => {
  it("rolls back every listener when one is refused, so a retry hears each event once", async () => {
    vi.resetModules();
    handlers.clear();
    const messaging = await import("@/lib/ipc/messaging");
    vi.mocked(messaging.onMessage).mockImplementation((event, handler) => {
      const key: string = event;
      handlers.set(key, handler);
      const stop = fakeSubscription(() => handlers.delete(key));
      const isRefused = key === EventType.FEED_IGNORE_CHANGED && !handlers.has("refused-once");
      if (!isRefused) {
        return stop;
      }

      handlers.set("refused-once", () => undefined);
      return Object.assign(() => stop(), {
        async ready() {
          throw new Error("refused");
        }
      });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fresh = await import("@/lib/stores/workspace/change-feed/feed.svelte");

    fresh.keepFeedsOf([FRONT]);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(handlers.has(EventType.FEED_CHANGE)).toBe(false);
    fresh.keepFeedsOf([FRONT]);
    await vi.waitFor(() => expect(handlers.has(EventType.FEED_IGNORE_CHANGED)).toBe(true));

    expect(vi.mocked(messaging.onMessage).mock.calls.filter(([event]) => event === EventType.FEED_CHANGE)).toHaveLength(
      2
    );
    expect(handlers.has(EventType.FEED_CHANGE)).toBe(true);
  });
});
