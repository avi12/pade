// One operation at a time, in the order asked: the home for work that must not
// interleave, such as two writes into one session's composer or two switches of
// one branch. A failed operation rejects for its own caller and the queue moves
// on past it.

async function runAfter<T>({ previous, operation }: { previous: Promise<unknown>; operation: () => Promise<T> }) {
  await previous;
  return operation();
}

/** Resolves once `promise` settles either way - the queue's tail must keep
 *  moving past a failed operation, whose rejection its own caller handles. */
async function settled(promise: Promise<unknown>) {
  await Promise.allSettled([promise]);
}

/** Start each enqueued operation only after the previous one has finished. */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();

  return function enqueue<T>(operation: () => Promise<T>) {
    const request = runAfter({
      previous: tail,
      operation
    });
    tail = settled(request);
    return request;
  };
}

/** One serial queue per key (a session id, a project root), so work on one
 *  key waits its turn while other keys run freely. A key's queue is forgotten
 *  once its last operation settles, so the map holds only busy keys. */
export function createKeyedSerialQueue<Key>() {
  const tails = new Map<Key, Promise<unknown>>();

  return function enqueue<T>({ key, operation }: { key: Key; operation: () => Promise<T> }) {
    const request = runAfter({
      previous: tails.get(key) ?? Promise.resolve(),
      operation
    });
    const tail = settled(request);
    tails.set(key, tail);

    async function forgetWhenLast() {
      await tail;
      const isLastQueued = tails.get(key) === tail;
      if (isLastQueued) {
        tails.delete(key);
      }
    }

    queueMicrotask(async () => await forgetWhenLast());
    return request;
  };
}
