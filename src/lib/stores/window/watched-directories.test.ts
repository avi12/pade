import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  sent: new Array<string[]>(),
  isFailing: false
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    WATCH_DIRS: "watch_dirs"
  },
  async sendMessage(_command: string, { dirs }: { dirs: string[] }) {
    backend.sent.push(dirs);

    if (backend.isFailing) {
      throw new Error("watch unavailable");
    }
  }
}));

const { createWatchedDirectories } = await import("@/lib/stores/window/watched-directories");

async function flush() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

function ignore() {
  return undefined;
}

beforeEach(() => {
  backend.sent.length = 0;
  backend.isFailing = false;
});

describe("watched directories", () => {
  it("sends the union, so one consumer letting go keeps the other's folders", async () => {
    const watchDirectories = createWatchedDirectories();
    const stopPicker = watchDirectories({
      dirs: ["C:/roots"],
      onError: ignore
    });
    await flush();
    watchDirectories({
      dirs: ["C:/recent"],
      onError: ignore
    });
    await flush();
    stopPicker();
    await flush();
    expect(backend.sent).toEqual([["C:/roots"], ["C:/recent", "C:/roots"], ["C:/recent"]]);
  });

  it("never sends the set without a consumer's folders while it swaps them", async () => {
    const watchDirectories = createWatchedDirectories();
    const stop = watchDirectories({
      dirs: ["C:/first"],
      onError: ignore
    });
    await flush();
    stop();
    watchDirectories({
      dirs: ["C:/second"],
      onError: ignore
    });
    await flush();
    expect(backend.sent).toEqual([["C:/first"], ["C:/second"]]);
  });

  it("tells the registered consumers when the watch could not be armed", async () => {
    backend.isFailing = true;
    const watchDirectories = createWatchedDirectories();
    const onError = vi.fn();
    watchDirectories({
      dirs: ["C:/roots"],
      onError
    });
    await flush();
    expect(onError).toHaveBeenCalledOnce();
  });
});
