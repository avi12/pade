// A count per key, dropped once it falls back to zero: followers of a
// resource, or the number of picks made for a session. Plain bookkeeping that
// no view reads, so it stays a plain `Map` outside any reactive module.

export function createKeyCounter<Key>() {
  const counts = new Map<Key, number>();

  return {
    count: (key: Key) => counts.get(key) ?? 0,
    isEmpty: () => counts.size === 0,
    increment(key: Key) {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
    decrement(key: Key) {
      const remaining = Math.max((counts.get(key) ?? 0) - 1, 0);
      const isDropped = remaining === 0;
      if (isDropped) {
        counts.delete(key);
        return remaining;
      }

      counts.set(key, remaining);
      return remaining;
    },
    forget(key: Key) {
      counts.delete(key);
    }
  };
}
