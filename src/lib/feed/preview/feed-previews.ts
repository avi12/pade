// The lazily fetched card previews - the diff, picture, clip or rendered
// document each card shows when opened - cached per card id for the life of one
// mounted view. The Change Feed keys them by event id (not path) so repeated
// edits to the same file - distinct events sharing a path - each render their
// own preview rather than the stale first one; the commit view, reading the same
// previews out of a commit through its own source, keys them by path. Every
// fetch runs on a card's first open only, so a view full of images or docs never
// fetches them all at once.

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import type { DiffLine } from "@/lib/code/diff";
import { markdownDocument, sandboxedHtmlDocument } from "@/lib/code/sandbox-document";
import { isImagePath, isMarkdownPath, isVideoPath } from "@/lib/feed/preview/preview";
import { previewLines } from "@/lib/feed/preview/preview-lines";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import type { FeedImage, FeedVideo } from "@/lib/types/feed";
import { afterDelay } from "@/lib/util/async/delay";

/** A markdown/HTML card shows a Code|Preview toggle: Code is the diff (the
 *  feed's core purpose, so the default), Preview is the rendered result in a
 *  sandboxed iframe. */
export const PreviewPane = {
  CODE: "code",
  PREVIEW: "preview"
} as const;
export type PreviewPane = (typeof PreviewPane)[keyof typeof PreviewPane];

// A video card usually opens while the agent is still writing the file, and
// ffmpeg can't read a half-written MP4 (its index lands last). So an empty
// transcode is retried a few times before the card gives up on it.
const VIDEO_TRANSCODE_ATTEMPTS = 5;
const VIDEO_RETRY_DELAY_MS = 1500;

async function transcodeVideo(path: string) {
  for (let attempt = 1; attempt < VIDEO_TRANSCODE_ATTEMPTS; attempt += 1) {
    const video = await sendMessage(Command.FEED_VIDEO, { path });
    if (video) {
      return video;
    }

    await afterDelay(VIDEO_RETRY_DELAY_MS);
  }

  return sendMessage(Command.FEED_VIDEO, { path });
}

/** The fetches a card can make; each fails (and is retried) on its own. */
const PreviewKind = {
  DIFF: "diff",
  IMAGE: "image",
  VIDEO: "video",
  DOCUMENT: "document"
} as const;
type PreviewKind = (typeof PreviewKind)[keyof typeof PreviewKind];

function fetchKey({ kind, id }: { kind: PreviewKind; id: string }) {
  return `${kind}:${id}`;
}

/** One card whose previews are cached under `id`. */
export interface PreviewCard {
  id: string;
  path: string;
}

/** Where a card's previews are read from, one fetch per preview kind. */
export interface PreviewSource {
  diff: (path: string) => Promise<DiffLine[]>;
  image: (path: string) => Promise<FeedImage | null>;
  video: (path: string) => Promise<FeedVideo | null>;
  text: (path: string) => Promise<string | null>;
}

// The Change Feed's source: the file as it is now in the watched project.
// Git-free diff: the backend hands over the session baseline and the current
// content; the shared parse+render path draws the diff (or the whole file when
// the baseline landed late - see previewLines).
const FEED_SOURCE: PreviewSource = {
  diff: async path => previewLines(await sendMessage(Command.FEED_DIFF, { path })),
  image: path => sendMessage(Command.FEED_IMAGE, { path }),
  video: transcodeVideo,
  text: path => sendMessage(Command.FEED_TEXT, { path })
};

// The iframe srcdoc for a file's current text: markdown is rendered to a full
// themed document, an HTML file is shown as-is (both inert - see
// SandboxedPreview).
function previewDocument({ path, text }: { path: string; text: string }) {
  return isMarkdownPath(path) ? markdownDocument(text) : sandboxedHtmlDocument(text);
}

export function createFeedPreviews(source = FEED_SOURCE) {
  // The parsed diff lines per card, or `null` when the fetch failed.
  const diffCache = new SvelteMap<string, DiffLine[] | null>();
  // The data URL for an image card, or `null` when the backend has nothing to
  // show (gone, or over its size cap).
  const imageCache = new SvelteMap<string, string | null>();
  // Transcoded clips. A transcode takes a moment, so a video card expands at
  // once and shows a loading state until its entry lands.
  const videoCache = new SvelteMap<string, FeedVideo | null>();
  // The sandbox-ready srcdoc (a full HTML document for markdown, the raw file
  // text for HTML), or `null` when its text couldn't be fetched.
  const documentCache = new SvelteMap<string, string | null>();
  // Fetches that failed, per kind and id, so a re-opened previously-failed card
  // shows "Couldn't load" rather than the empty-cache "No preview" message - and
  // a document that loads never clears a diff that failed, or the reverse.
  const failedFetches = new SvelteSet<string>();
  // The pane each previewable card shows, Code until switched.
  const paneById = new SvelteMap<string, PreviewPane>();
  // Fetches under way, so a card opened twice (or two views of one card) shares
  // one fetch - one video transcode, not two. Bookkeeping, never rendered.
  const inFlight = new Map<string, Promise<void>>();
  // The card kind each id was loaded as, for `failedIds`. Bookkeeping.
  const cardKinds = new Map<string, PreviewKind>();

  /** Whether the fetch behind the pane a card shows failed. */
  const failedIds = {
    has(id: string) {
      const isPreviewPane = paneById.get(id) === PreviewPane.PREVIEW;
      const kind = isPreviewPane ? PreviewKind.DOCUMENT : (cardKinds.get(id) ?? PreviewKind.DIFF);
      return failedFetches.has(
        fetchKey({
          kind,
          id
        })
      );
    }
  };

  /** Run `operation` for one kind and id once at a time, sharing it with any caller
   *  that asks while it runs; a failure is recorded against that kind only. */
  async function fetchOnce({
    kind,
    id,
    isCached,
    operation
  }: {
    kind: PreviewKind;
    id: string;
    isCached: boolean;
    operation: (outcome: { recordSuccess: () => void }) => Promise<void>;
  }) {
    const key = fetchKey({
      kind,
      id
    });
    const running = inFlight.get(key);
    if (running) {
      return running;
    }

    if (isCached) {
      return;
    }

    async function run() {
      try {
        await operation({ recordSuccess: () => failedFetches.delete(key) });
      } catch {
        failedFetches.add(key);
      } finally {
        inFlight.delete(key);
      }
    }

    const pending = run();
    inFlight.set(key, pending);
    return pending;
  }

  // Fill `cache` for `id` from `load` once, recording a failure instead of
  // rejecting - the shared lazy fetch behind every card preview.
  async function loadOnce<Preview>({
    kind,
    cache,
    id,
    load
  }: {
    kind: PreviewKind;
    cache: SvelteMap<string, Preview | null>;
    id: string;
    load: () => Promise<Preview | null>;
  }) {
    cardKinds.set(id, kind);
    await fetchOnce({
      kind,
      id,
      isCached: cache.has(id),
      async operation({ recordSuccess }) {
        try {
          cache.set(id, await load());
        } catch (error) {
          cache.set(id, null);
          throw error;
        }

        recordSuccess();
      }
    });
  }

  /** Fill the preview cache for one card - the picture for an image, the clip
   *  for a video, else the baseline diff. Never rejects. */
  async function loadCardPreview({ id, path }: PreviewCard) {
    if (isImagePath(path)) {
      await loadOnce({
        kind: PreviewKind.IMAGE,
        cache: imageCache,
        id,
        load: async () => (await source.image(path))?.dataUrl ?? null
      });
      return;
    }

    if (isVideoPath(path)) {
      await loadOnce({
        kind: PreviewKind.VIDEO,
        cache: videoCache,
        id,
        load: () => source.video(path)
      });
      return;
    }

    await loadOnce({
      kind: PreviewKind.DIFF,
      cache: diffCache,
      id,
      load: () => source.diff(path)
    });
  }

  /** Whether a card's `loadCardPreview` fetch has landed, failed or not. */
  function isCardPreviewLoaded({ id, path }: PreviewCard) {
    if (isImagePath(path)) {
      return imageCache.has(id);
    }

    if (isVideoPath(path)) {
      return videoCache.has(id);
    }

    return diffCache.has(id);
  }

  /** Fetch a markdown/HTML card's text and cache its srcdoc, on the first
   *  switch to Preview only. Never rejects. */
  async function loadPreviewDocument({ id, path }: PreviewCard) {
    await fetchOnce({
      kind: PreviewKind.DOCUMENT,
      id,
      isCached: documentCache.has(id),
      async operation({ recordSuccess }) {
        let text: string | null;
        try {
          text = await source.text(path);
        } catch (error) {
          documentCache.set(id, null);
          throw error;
        }

        // Nothing to render is not a failure - and not a success either, so an
        // earlier failure for this card still reads as one.
        if (text === null) {
          documentCache.set(id, null);
          return;
        }

        documentCache.set(
          id,
          previewDocument({
            path,
            text
          })
        );
        recordSuccess();
      }
    });
  }

  return {
    diffCache,
    imageCache,
    videoCache,
    documentCache,
    failedIds,
    paneById,
    loadCardPreview,
    isCardPreviewLoaded,
    loadPreviewDocument,
    paneOf: (id: string) => paneById.get(id) ?? PreviewPane.CODE
  };
}

export type FeedPreviews = ReturnType<typeof createFeedPreviews>;
