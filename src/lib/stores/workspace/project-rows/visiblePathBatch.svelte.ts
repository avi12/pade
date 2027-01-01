// Shared lazy, per-project lookups for project rows (the language icon, the
// branch chip). One IntersectionObserver per lookup watches every row; paths
// whose rows become visible (or come near it) coalesce into one backend batch,
// and one reactive cache feeds every surface - so a list of any length only ever
// asks the backend about the rows on or near the screen, never one call per row
// and never the whole list up front.

import { SvelteMap, SvelteSet } from "svelte/reactivity";

import { latestOnlyByKey } from "@/lib/util/async/latest-only";
import { normalizePath } from "@/lib/util/paths";

/** How many project paths each row lookup keeps cached - comfortably more than
 *  a recent-projects list shows, so scrolling back never re-asks the backend. */
export const PROJECT_ROW_CACHE_LIMIT = 256;

/** How far past a list's scrolled edges a row already counts as on screen -
 *  half the list's height either way, so the rows a scroll is about to reveal
 *  arrive with their badge, branch and language bar already in place. A
 *  `scrollMargin`, not a `rootMargin`: the rows scroll inside their list, whose
 *  clip a margin on the viewport never reaches past. */
const NEARBY_ROWS_MARGIN = "50% 0px";

/** One lazily-loaded, visibility-driven lookup keyed by project path. */
export function createVisiblePathBatch<Value>({
  load,
  cacheLimit,
  onVisiblePathsChange
}: {
  /** Resolve a batch of paths; a path missing from the result is probed empty. */
  load: (paths: string[]) => Promise<Record<string, Value>>;
  /** Oldest entries are evicted beyond this many cached paths. */
  cacheLimit: number;
  /** Told the paths on screen whenever a row enters or leaves the screen - for
   *  a lookup that keeps a live watch on exactly those rows. */
  onVisiblePathsChange?: (paths: string[]) => void;
}) {
  const values = new SvelteMap<string, Value | null>();
  const originalPaths = new SvelteMap<string, string>();
  /** The newest load per path wins, whether a batch or a one-path refresh. */
  const settleLoad = latestOnlyByKey<string>();
  const refreshRequests = new SvelteMap<string, symbol>();
  const pending = new SvelteSet<string>();
  // Cached values still shown, but re-asked the next time their row is on screen.
  const staleKeys = new SvelteSet<string>();
  const visibleCounts = new SvelteMap<string, number>();
  const observed = new WeakMap<
    Element,
    {
      key: string;
      isVisible: boolean;
    }
  >();
  let observer: IntersectionObserver | undefined;
  // Rows that asked to hear when they are really on screen - the row observer
  // answers early, inside its margin, so this one has none.
  const screenListeners = new WeakMap<Element, (isOnScreen: boolean) => void>();
  let screenObserver: IntersectionObserver | undefined;
  let isLoading = false;
  let isFlushQueued = false;

  function publish({ key, value }: { key: string; value: Value | null }) {
    staleKeys.delete(key);
    values.set(key, value);

    if (values.size <= cacheLimit) {
      return;
    }

    const oldest = values.keys().next().value;
    if (oldest !== undefined) {
      values.delete(oldest);
      originalPaths.delete(oldest);
    }
  }

  /** One batch's outcome, never rejecting: every path in it settles against
   *  the same answer, and a failure leaves them unresolved for a later retry. */
  async function loadOutcome(paths: string[]) {
    try {
      return {
        isLoaded: true,
        loaded: await load(paths)
      } as const;
    } catch (error) {
      console.warn("pade: project row lookup failed, will retry on the next mount", error);
      return { isLoaded: false } as const;
    }
  }

  async function flushPending() {
    isFlushQueued = false;

    if (isLoading || pending.size === 0) {
      return;
    }

    const keys = [...pending];
    pending.clear();
    const paths = keys.map(key => originalPaths.get(key) ?? key);
    const loading = loadOutcome(paths);
    isLoading = true;
    const answers = await Promise.all(
      keys.map(key =>
        settleLoad({
          key,
          promise: loading,
          isCurrent: () => true
        })
      )
    );
    isLoading = false;

    for (const [i, answer] of answers.entries()) {
      if (!answer.isFresh) {
        continue;
      }

      const outcome = answer.value;
      if (outcome.isLoaded) {
        publish({
          key: keys[i],
          value: outcome.loaded[paths[i]] ?? null
        });
      }
    }

    if (pending.size > 0) {
      scheduleFlush();
    }
  }

  function scheduleFlush() {
    if (isFlushQueued) {
      return;
    }

    isFlushQueued = true;
    queueMicrotask(flushPending);
  }

  /** Queue one path through the shared batch (non-visual consumers, tests). */
  function request(path: string) {
    const key = normalizePath(path);
    const isFresh = values.has(key) && !staleKeys.has(key);
    const isRefreshUnneeded = isFresh || refreshRequests.has(key);
    if (isRefreshUnneeded) {
      return;
    }

    if (!originalPaths.has(key)) {
      originalPaths.set(key, path);
    }

    pending.add(key);
    scheduleFlush();
  }

  function adjustVisibility({ key, isBecomingVisible }: { key: string; isBecomingVisible: boolean }) {
    const count = visibleCounts.get(key) ?? 0;
    const next = Math.max(0, count + (isBecomingVisible ? 1 : -1));
    if (next === 0) {
      visibleCounts.delete(key);
    } else {
      visibleCounts.set(key, next);
    }

    const isOnScreenChange = (count === 0) !== (next === 0);
    if (isOnScreenChange) {
      onVisiblePathsChange?.([...visibleCounts.keys()].map(visibleKey => originalPaths.get(visibleKey) ?? visibleKey));
    }
  }

  function rowObserver() {
    observer ??= new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const state = observed.get(entry.target);
          if (!state || state.isVisible === entry.isIntersecting) {
            continue;
          }

          state.isVisible = entry.isIntersecting;
          adjustVisibility({
            key: state.key,
            isBecomingVisible: entry.isIntersecting
          });

          if (entry.isIntersecting) {
            request(originalPaths.get(state.key) ?? state.key);
          }
        }
      },
      { scrollMargin: NEARBY_ROWS_MARGIN }
    );
    return observer;
  }

  function onScreenObserver() {
    screenObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        screenListeners.get(entry.target)?.(entry.isIntersecting);
      }
    });
    return screenObserver;
  }

  /** Cached value: `undefined` while unresolved, `null` when probed empty. */
  function value(path: string) {
    return values.get(normalizePath(path));
  }

  /** Probe one path immediately, bypassing the batch, and publish the result. */
  async function refresh(path: string) {
    const key = normalizePath(path);
    const refreshRequest = Symbol(key);
    refreshRequests.set(key, refreshRequest);
    pending.delete(key);

    let answer: Awaited<ReturnType<typeof settleLoad<Record<string, Value>>>>;
    try {
      answer = await settleLoad({
        key,
        promise: load([path]),
        isCurrent: () => true
      });
    } catch {
      return undefined;
    } finally {
      if (refreshRequests.get(key) === refreshRequest) {
        refreshRequests.delete(key);
      }
    }

    if (!answer.isFresh) {
      return value(path);
    }

    const loadedValue = answer.value[path] ?? null;
    publish({
      key,
      value: loadedValue
    });
    return loadedValue;
  }

  /** Attachment that requests a path once its row is on or near the screen.
   *  `onScreenChange` hears whenever the row itself comes on or goes off screen
   *  - not merely near it - for a row that animates only what lands in view. */
  function observe({ path, onScreenChange }: { path: string; onScreenChange?: (isOnScreen: boolean) => void }) {
    return (element: Element) => {
      const key = normalizePath(path);
      originalPaths.set(key, path);
      const state = {
        key,
        isVisible: false
      };
      observed.set(element, state);

      const isObserverAvailable = typeof IntersectionObserver !== "undefined";
      if (isObserverAvailable) {
        rowObserver().observe(element);

        if (onScreenChange) {
          screenListeners.set(element, onScreenChange);
          onScreenObserver().observe(element);
        }
      } else {
        onScreenChange?.(true);
        state.isVisible = true;
        adjustVisibility({
          key,
          isBecomingVisible: true
        });
        request(path);
      }

      return () => {
        observer?.unobserve(element);
        screenObserver?.unobserve(element);
        screenListeners.delete(element);

        if (state.isVisible) {
          adjustVisibility({
            key,
            isBecomingVisible: false
          });
        }

        observed.delete(element);
      };
    };
  }

  /** Forget every cached value and re-request the rows still on screen - for a
   *  value that changes under us (a branch switch) without an event per path. */
  function invalidate() {
    values.clear();
    for (const key of visibleCounts.keys()) {
      request(originalPaths.get(key) ?? key);
    }
  }

  /** Keep showing every cached value but re-ask the backend for each one, the
   *  rows on screen now and the rest once they scroll into view - for a value
   *  that may have changed (a project gaining a `tsconfig.json`) where blanking
   *  it while it reloads would only flicker. */
  function revalidate() {
    for (const key of values.keys()) {
      staleKeys.add(key);
    }
    for (const key of visibleCounts.keys()) {
      request(originalPaths.get(key) ?? key);
    }
  }

  return {
    value,
    request,
    refresh,
    observe,
    invalidate,
    revalidate
  };
}
