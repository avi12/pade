import { describe, expect, it, vi } from "vitest";

import type { MessageSubscription } from "@/lib/ipc/define-tauri-messaging";

const feed: {
  opened: number;
  stopped: number;
  confirm: () => void;
} = vi.hoisted(() => ({
  opened: 0,
  stopped: 0,
  confirm: () => undefined
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {},
  EventType: {
    FEED_CHANGE: "feed://change"
  },
  onMessage() {
    feed.opened += 1;
    const subscription: MessageSubscription = Object.assign(
      () => {
        feed.stopped += 1;
      },
      {
        async ready() {
          await new Promise<void>(resolve => {
            feed.confirm = resolve;
          });
          return subscription;
        }
      }
    );
    return subscription;
  },
  sendMessage: async () => null
}));

const { createAutoNamer, namingSignal } = await import("@/lib/agent/auto-name");

const PROJECT = "C:\\pade\\workspaces\\temp-42";

describe("namingSignal", () => {
  it("returns the normalized path for a real source change", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: "C:\\pade\\workspaces\\temp-42\\src\\main.ts"
    });

    expect(signal).toBe("c:/pade/workspaces/temp-42/src/main.ts");
  });

  it("matches across separator and casing differences", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: "c:/PADE/workspaces/TEMP-42/index.html"
    });

    expect(signal).toBe("c:/pade/workspaces/temp-42/index.html");
  });

  it("ignores changes outside the workspace", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: "C:\\elsewhere\\main.ts"
    });

    expect(signal).toBeNull();
  });

  it("ignores dot-dirs like .git", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: `${PROJECT}\\.git\\HEAD`
    });

    expect(signal).toBeNull();
  });

  it("ignores dotfiles at any depth", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: `${PROJECT}\\src\\.env`
    });

    expect(signal).toBeNull();
  });

  it("ignores the workspace dir itself", () => {
    const signal = namingSignal({
      projectDirectory: PROJECT,
      changedPath: PROJECT
    });

    expect(signal).toBeNull();
  });
});

describe("createAutoNamer", () => {
  it("stops a listener disposed before the backend confirmed it, and never starts again", async () => {
    const namer = createAutoNamer({
      isOptedOut: () => false,
      labelOf: () => undefined
    });
    const starting = namer.start();
    namer.dispose();
    feed.confirm();
    await starting;
    await namer.start();

    expect(feed.opened).toBe(1);
    expect(feed.stopped).toBe(1);
  });
});
