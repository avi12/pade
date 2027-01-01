// One in-flight run per key: a caller that arrives while its key's run is
// pending joins it instead of starting a second one. The entry is plain
// bookkeeping, never read reactively, so it stays out of any `$effect`'s
// dependencies. A run forgotten early (an invalidation) is never cleared by
// its own late settle once a newer run has taken the key, and a settled run is
// gone before its callers resume, so the next call always starts afresh.

interface InFlightRun<T> {
  claim: symbol;
  promise: Promise<T>;
}

export function createKeyedInFlight<Key, T>() {
  const running = new Map<Key, InFlightRun<T>>();

  function forget(key: Key) {
    running.delete(key);
  }

  /** `start` is an async function, so it settles through its promise and the
   *  entry is always in place before it can be cleared. */
  function join({ key, start }: { key: Key; start: () => Promise<T> }) {
    const current = running.get(key);
    if (current) {
      return current.promise;
    }

    const claim = Symbol("in-flight run");
    async function runThenForget() {
      try {
        return await start();
      } finally {
        const isStillRunning = running.get(key)?.claim === claim;
        if (isStillRunning) {
          forget(key);
        }
      }
    }

    const promise = runThenForget();
    running.set(key, {
      claim,
      promise
    });
    return promise;
  }

  return {
    join,
    forget
  };
}
