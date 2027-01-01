// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The order of the results: best match first, newest first or oldest first.
// Chosen in the popup and remembered there (localStorage, SORT_KEY); it
// changes only the order, never which messages match.

export const SORT_KEY = "good-search:sort";

export const SORTS = ["relevance", "newest", "oldest"] as const;
export type Sort = (typeof SORTS)[number];

export const DEFAULT_SORT: Sort = "relevance";

export const isSort = (value: unknown): value is Sort => (SORTS as readonly unknown[]).includes(value);

/** A sort in canonical form, whatever was stored or sent (or nothing). */
export const normalizeSort = (raw?: unknown): Sort => (isSort(raw) ? raw : DEFAULT_SORT);

/** The next sort, after the last the first: what Alt+S does. */
export const nextSort = (sort: Sort): Sort => SORTS[(SORTS.indexOf(sort) + 1) % SORTS.length] ?? DEFAULT_SORT;
