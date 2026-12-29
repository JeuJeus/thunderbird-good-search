// SPDX-License-Identifier: AGPL-3.0-or-later

export interface TopK<T> {
  readonly offer: (item: T) => void;
  /** The kept items, best first. */
  readonly items: () => readonly T[];
  /** The item an offer must beat once `limit` are kept; undefined until then. */
  readonly bar: () => T | undefined;
}

/**
 * Collects the best `limit` items by `compare` (negative = a ranks first)
 * without sorting everything: O(n log k) with a small k. Runs once per
 * matching record, so it keeps one sorted array and changes it in place.
 */
export const createTopK = <T>(limit: number, compare: (a: T, b: T) => number): TopK<T> => {
  const kept: T[] = [];

  /** Where `item` goes in `kept`: after every item that ranks before or with it. */
  const insertionIndex = (item: T): number => {
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const other = kept[mid] as T;
      if (compare(other, item) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const offer = (item: T): void => {
    if (limit <= 0) return;
    const last = kept.at(-1);
    if (kept.length === limit && last !== undefined && compare(item, last) >= 0) return;
    kept.splice(insertionIndex(item), 0, item);
    if (kept.length > limit) kept.pop();
  };

  return { offer, items: () => [...kept], bar: () => (kept.length === limit ? kept.at(-1) : undefined) };
};
