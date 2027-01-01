import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

const backend = vi.hoisted(() => ({
  calls: new Array<string>(),
  answers: new Array<PromiseWithResolvers<string | null>>(),
  gitState: new Array<(message: { data: { root: string } }) => Promise<void>>(),
  isStopped: false
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    VCS_REMOTE_URL: "vcs_remote_url"
  },
  EventType: {
    GIT_STATE: "git://state"
  },
  onMessage(_type: string, handler: (message: { data: { root: string } }) => Promise<void>) {
    backend.calls.push("listen");
    backend.gitState.push(handler);
    return fakeSubscription(() => {
      backend.isStopped = true;
    });
  },
  async sendMessage(command: string) {
    backend.calls.push(command);
    const answer = Promise.withResolvers<string | null>();
    backend.answers.push(answer);
    return await answer.promise;
  }
}));

const { createRemoteUrls } = await import("@/panels/vcs/remoteUrls.svelte");

const PROJECT = "C:/projects/pade";

async function flush() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  backend.calls.length = 0;
  backend.answers.length = 0;
  backend.gitState.length = 0;
  backend.isStopped = false;
});

describe("remote urls", () => {
  it("listens before the first read, and reads once for two followers", async () => {
    const remotes = createRemoteUrls();
    remotes.follow(PROJECT);
    remotes.follow(PROJECT);
    await flush();
    expect(backend.calls).toEqual(["listen", "vcs_remote_url"]);
  });

  it("drops an older answer that lands after a newer one", async () => {
    const remotes = createRemoteUrls();
    remotes.follow(PROJECT);
    await flush();
    const changed = backend.gitState[0]?.({
      data: {
        root: PROJECT
      }
    });
    await flush();
    backend.answers[1]?.resolve(null);
    await changed;
    backend.answers[0]?.resolve("https://example.com/old.git");
    await flush();
    expect(remotes.of(PROJECT)).toBeNull();
  });

  it("stops listening once the last follower leaves", () => {
    const remotes = createRemoteUrls();
    const stopFirst = remotes.follow(PROJECT);
    const stopSecond = remotes.follow("C:/projects/other");
    stopFirst();
    expect(backend.isStopped).toBe(false);
    stopSecond();
    expect(backend.isStopped).toBe(true);
  });
});
