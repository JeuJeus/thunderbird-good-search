// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The in-memory search index: up to ~100k records, changed as mail arrives, so
// it is a Map changed in place (see eslint.config.ts). It hands out immutable
// snapshots only.

import { prepare, type PreparedEntry } from "../core/search.ts";
import type { MessageRecord } from "../core/record.ts";
import type { IndexSnapshot } from "../core/session.ts";
import { createEmitter } from "./emitter.ts";

/** One change of the index: records added or replaced, and ids removed. */
export interface IndexChange {
  readonly upserted: readonly MessageRecord[];
  readonly removed: readonly number[];
}

export interface MessageIndex {
  readonly upsert: (records: readonly MessageRecord[]) => void;
  readonly remove: (ids: readonly number[]) => void;
  /** Reports each change as it happens, so others can follow the index without scanning it. */
  readonly subscribe: (fn: (change: IndexChange) => void) => () => void;
  readonly get: (id: number) => MessageRecord | undefined;
  readonly size: () => number;
  readonly idsExcept: (seen: ReadonlySet<number>) => readonly number[];
  /** An immutable view for search sessions; the same object until the index changes. */
  readonly snapshot: () => IndexSnapshot;
}

/** The in-memory search index: records by message id, each prepared for searching. */
export const createMessageIndex = (): MessageIndex => {
  const byId = new Map<number, PreparedEntry>();
  let version = 0;
  let cached: IndexSnapshot | null = null;
  const changes = createEmitter<IndexChange>();

  const changed = (): void => {
    version++;
    cached = null;
  };

  return {
    upsert(records) {
      if (records.length === 0) return;
      for (const record of records) byId.set(record.id, prepare(record));
      changed();
      changes.emit({ upserted: records, removed: [] });
    },
    remove(ids) {
      const removed = ids.filter((id) => byId.delete(id));
      if (removed.length === 0) return;
      changed();
      changes.emit({ upserted: [], removed });
    },
    subscribe: changes.subscribe,
    get: (id) => byId.get(id)?.record,
    size: () => byId.size,
    idsExcept: (seen) => [...byId.keys()].filter((id) => !seen.has(id)),
    snapshot() {
      cached ??= { version, entries: [...byId.values()] };
      return cached;
    },
  };
};
