// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Collects the best `limit` items by `compare` (negative = a ranks first)
 * without sorting everything: O(n log k) with a small k.
 */
export const createTopK = (limit, compare) => {
  const kept = [];

  const insertionIndex = (item) => {
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compare(kept[mid], item) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const offer = (item) => {
    if (limit <= 0) return;
    if (kept.length === limit && compare(item, kept[limit - 1]) >= 0) return;
    kept.splice(insertionIndex(item), 0, item);
    if (kept.length > limit) kept.pop();
  };

  return { offer, items: () => [...kept] };
};
