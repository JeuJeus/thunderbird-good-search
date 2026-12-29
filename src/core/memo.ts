// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * `compute`, remembering each result by its key: for pure functions that are
 * costly and called with few distinct keys. The cache is never emptied.
 */
export const memoize = <K, V>(compute: (key: K) => V): ((key: K) => V) => {
  const cache = new Map<K, V>();
  return (key) => {
    if (cache.has(key)) return cache.get(key) as V;
    const value = compute(key);
    cache.set(key, value);
    return value;
  };
};
