import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFeedPreviews, PreviewPane } from "@/lib/feed/preview/feed-previews";
import { Command } from "@/lib/ipc/messaging";
import type * as messagingModule from "@/lib/ipc/messaging";

const mocks = vi.hoisted(() => ({
  sendMessage: vi.fn<(command: string, data?: unknown) => Promise<unknown>>()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => ({
  ...(await importOriginal<typeof messagingModule>()),
  sendMessage: mocks.sendMessage
}));

describe("feed previews", () => {
  beforeEach(() => {
    mocks.sendMessage.mockReset();
  });

  it("fetches a card's diff once and caches it by event id", async () => {
    mocks.sendMessage.mockResolvedValue({
      before: "a\n",
      after: "b\n"
    });
    const previews = createFeedPreviews();
    const card = {
      id: "e1",
      path: "src/a.ts"
    };

    await previews.loadCardPreview(card);
    await previews.loadCardPreview(card);

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.FEED_DIFF, { path: "src/a.ts" });
    expect(previews.diffCache.get("e1")?.length).toBeGreaterThan(0);
  });

  it("records a failed fetch instead of rejecting", async () => {
    mocks.sendMessage.mockRejectedValue(new Error("gone"));
    const previews = createFeedPreviews();

    await previews.loadCardPreview({
      id: "e2",
      path: "logo.png"
    });

    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.FEED_IMAGE, { path: "logo.png" });
    expect(previews.failedIds.has("e2")).toBe(true);
    expect(previews.imageCache.get("e2")).toBeNull();
  });

  it("renders a markdown card's document for its Preview pane", async () => {
    mocks.sendMessage.mockResolvedValue("# Title");
    const previews = createFeedPreviews();

    await previews.loadPreviewDocument({
      id: "e3",
      path: "README.md"
    });

    expect(mocks.sendMessage).toHaveBeenCalledWith(Command.FEED_TEXT, { path: "README.md" });
    expect(previews.documentCache.get("e3")).toContain("Title");
  });

  it("reads every preview through a given source instead of the watch", async () => {
    const source = {
      diff: vi.fn(async () => []),
      image: vi.fn(async () => ({ dataUrl: "data:image/png;base64,AA==" })),
      video: vi.fn(async () => null),
      text: vi.fn(async () => "# Committed")
    };
    const previews = createFeedPreviews(source);
    const card = {
      id: "logo.png",
      path: "logo.png"
    };

    expect(previews.isCardPreviewLoaded(card)).toBe(false);
    await previews.loadCardPreview(card);
    await previews.loadPreviewDocument({
      id: "README.md",
      path: "README.md"
    });

    expect(previews.isCardPreviewLoaded(card)).toBe(true);
    expect(previews.imageCache.get("logo.png")).toBe("data:image/png;base64,AA==");
    expect(previews.documentCache.get("README.md")).toContain("Committed");
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it("shows the Code pane until a card is switched", () => {
    const previews = createFeedPreviews();
    expect(previews.paneOf("e4")).toBe(PreviewPane.CODE);

    previews.paneById.set("e4", PreviewPane.PREVIEW);
    expect(previews.paneOf("e4")).toBe(PreviewPane.PREVIEW);
  });
});

describe("createFeedPreviews in flight", () => {
  it("shares one fetch between two opens of the same card", async () => {
    const clip = Promise.withResolvers<null>();
    const video = vi.fn(async () => clip.promise);
    const previews = createFeedPreviews({
      diff: async () => [],
      image: async () => null,
      video,
      text: async () => null
    });
    const card = {
      id: "clip",
      path: "C:/work/out.mp4"
    };

    const first = previews.loadCardPreview(card);
    const second = previews.loadCardPreview(card);
    clip.resolve(null);
    await Promise.all([first, second]);

    expect(video).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed diff failed after the card's document loads", async () => {
    const previews = createFeedPreviews({
      async diff() {
        throw new Error("gone");
      },
      image: async () => null,
      video: async () => null,
      text: async () => "# Title"
    });
    const card = {
      id: "doc",
      path: "C:/work/README.md"
    };

    await previews.loadCardPreview(card);
    await previews.loadPreviewDocument(card);

    expect(previews.failedIds.has(card.id)).toBe(true);
    previews.paneById.set(card.id, PreviewPane.PREVIEW);
    expect(previews.failedIds.has(card.id)).toBe(false);
  });
});
