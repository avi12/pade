// A load whose answer only counts while it is still the newest one asked for
// and its subject (a project, a path) is still the one on screen. One home for
// the "ignore a late answer for the project we already left" check, so a new
// loader cannot forget it on one of its branches.

/** What a latest-only load settled to: its value, or that it went stale. */
type LatestAnswer<T> =
  | { isFresh: false }
  | {
      isFresh: true;
      value: T;
    };

const STALE = { isFresh: false } as const;

/**
 * One latest-only channel: each call supersedes the ones before it. The answer
 * is fresh only when no newer call was made and `isCurrent` still holds. A
 * rejection propagates only while fresh, so a caller's `catch` never handles an
 * error for a subject it has already left.
 */
export function latestOnly() {
  let generation = 0;
  return async function settle<T>({ promise, isCurrent }: { promise: Promise<T>; isCurrent: () => boolean }) {
    generation += 1;
    const ownGeneration = generation;
    function isFresh() {
      return ownGeneration === generation && isCurrent();
    }

    try {
      const value = await promise;
      if (!isFresh()) {
        return STALE;
      }

      const answer: LatestAnswer<T> = {
        isFresh: true,
        value
      };
      return answer;
    } catch (error) {
      if (!isFresh()) {
        return STALE;
      }

      throw error;
    }
  };
}

/**
 * A latest-only channel per key (a project root, a path): a call supersedes
 * only earlier calls for the same key, so refreshing one root never drops
 * another root's answer.
 */
export function latestOnlyByKey<Key>() {
  const channels = new Map<Key, ReturnType<typeof latestOnly>>();
  return async function settle<T>({
    key,
    promise,
    isCurrent
  }: {
    key: Key;
    promise: Promise<T>;
    isCurrent: () => boolean;
  }) {
    const channel = channels.get(key) ?? latestOnly();
    channels.set(key, channel);
    return channel({
      promise,
      isCurrent
    });
  };
}
