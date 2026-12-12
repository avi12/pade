/** The items with each key once, the first of a repeat kept. Keyed lists in a
 *  template (`{#each items as item (key)}`) throw on a repeated key and leave
 *  their panel unrendered, so a list built from outside data (paths, labels,
 *  names an agent or the disk reports) goes through this first. */
export function uniqueBy<T>({ items, key }: { items: readonly T[]; key: (item: T) => unknown }) {
  const seen = new Set<unknown>();
  const kept: T[] = [];
  for (const item of items) {
    const itemKey = key(item);
    if (seen.has(itemKey)) {
      continue;
    }

    seen.add(itemKey);
    kept.push(item);
  }

  return kept;
}

/** The values of a list, each once, in order. */
export function unique<T>(values: readonly T[]) {
  return [...new Set(values)];
}
