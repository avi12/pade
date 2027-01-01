import { describe, expect, it, vi } from "vitest";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";
import {
  heldProjects,
  onWatchesArmed,
  rewatchHeldProjects,
  watchHeldProjects
} from "@/lib/stores/workspace/change-feed/project-watch";

const APP = "C:/work/app";
const API = "C:/work/api";

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: vi.fn(async () => null)
}));

describe("heldProjects", () => {
  it("is every session's project once, plus the front one before it has a session", () => {
    expect(
      heldProjects({
        sessionProjects: [APP, API, APP],
        frontProject: "C:/work/new"
      })
    ).toEqual([API, APP, "C:/work/new"]);
  });

  it("holds nothing while no project is in front and no session runs", () => {
    expect(
      heldProjects({
        sessionProjects: [],
        frontProject: ""
      })
    ).toEqual([]);
  });
});

describe("watchHeldProjects", () => {
  it("asks the backend only when the held set changes, and again on demand", async () => {
    await watchHeldProjects([API, APP]);
    await watchHeldProjects([API, APP]);
    await watchHeldProjects([APP]);
    await rewatchHeldProjects();

    expect(vi.mocked(sendMessage).mock.calls).toEqual([
      [Command.WATCH_PROJECTS, { roots: [API, APP] }],
      [Command.WATCH_PROJECTS, { roots: [APP] }],
      [Command.WATCH_PROJECTS, { roots: [APP] }]
    ]);
  });

  it("tells subscribers each time a request settles, failed ones included", async () => {
    const listener = vi.fn(async () => {});
    const unsubscribe = onWatchesArmed(listener);
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("locked"));

    await expect(watchHeldProjects([API])).rejects.toThrow("locked");
    await rewatchHeldProjects();
    unsubscribe();
    await rewatchHeldProjects();

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("retries a set whose last request failed", async () => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("locked"));

    await expect(watchHeldProjects(["C:/work/retry"])).rejects.toThrow("locked");
    await watchHeldProjects(["C:/work/retry"]);

    expect(vi.mocked(sendMessage)).toHaveBeenCalledTimes(2);
  });

  it("sends overlapping sets one at a time, in the order asked", async () => {
    vi.mocked(sendMessage).mockClear();
    const first = Promise.withResolvers<null>();
    vi.mocked(sendMessage).mockImplementationOnce(async () => first.promise);

    const older = watchHeldProjects(["C:/work/one"]);
    const newer = watchHeldProjects(["C:/work/two"]);
    await Promise.resolve();
    expect(vi.mocked(sendMessage)).toHaveBeenCalledTimes(1);
    first.resolve(null);
    await Promise.all([older, newer]);

    expect(vi.mocked(sendMessage).mock.calls.map(([, data]) => data)).toEqual([
      { roots: ["C:/work/one"] },
      { roots: ["C:/work/two"] }
    ]);
  });

  it("keeps a newer set held when an older ask fails", async () => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("locked"));

    const older = watchHeldProjects(["C:/work/old"]);
    const newer = watchHeldProjects(["C:/work/new"]);
    await expect(older).rejects.toThrow("locked");
    await newer;
    await watchHeldProjects(["C:/work/new"]);

    expect(vi.mocked(sendMessage)).toHaveBeenCalledTimes(2);
  });
});
