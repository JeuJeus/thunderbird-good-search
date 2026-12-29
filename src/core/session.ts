// SPDX-License-Identifier: AGPL-3.0-or-later

import { cell } from "./cell.ts";
import { parseQuery, refines, type Query } from "./query.ts";
import { search, type PreparedEntry, type SearchOptions, type SearchOutcome } from "./search.ts";

/** The index as a search sees it: a version, and the entries of that version. */
export interface IndexSnapshot {
  readonly version: number;
  readonly entries: readonly PreparedEntry[];
}

export interface SearchSession {
  readonly search: (index: IndexSnapshot, input: string, options?: SearchOptions) => SearchOutcome;
}

interface PreviousSearch {
  readonly version: string;
  readonly query: Query;
  readonly matched: readonly PreparedEntry[];
}

/**
 * Remembers the previous search so that a refining query (the user typing on)
 * only scans the previous matches instead of the whole index. A new version of
 * the index starts the narrowing over, as does a change of the body index in
 * `options.body`. `onScan(entries)` is told what each search scans (for tests).
 */
export const createSearchSession = ({
  onScan = () => undefined,
}: { readonly onScan?: (entries: readonly PreparedEntry[]) => void } = {}): SearchSession => {
  const previous = cell<PreviousSearch | null>(null);

  return {
    search(index, input, options) {
      const query = parseQuery(input, options?.now);
      const version = `${index.version}:${options?.body?.version() ?? ""}`;
      const last = previous.get();
      const narrow = last?.version === version && refines(query, last.query, { withText: Boolean(options?.body) });
      const entries = narrow ? last.matched : index.entries;
      onScan(entries);
      const result = search(entries, query, options);
      previous.set({ version, query, matched: result.matched });
      return result;
    },
  };
};
