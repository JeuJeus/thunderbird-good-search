// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The in-memory search index: up to ~100k records, changed as mail arrives, so
// it is a Map changed in place (see eslint.config.ts). It hands out immutable
// snapshots only.

import { prepare, type PreparedEntry } from "../core/search.ts";
import { isCarriedOver, type MessageRecord } from "../core/record.ts";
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
  /** The ids of the carried-over records with the folder and Message-ID of one of `records`. */
  readonly twinsOf: (records: readonly MessageRecord[]) => readonly number[];
  /** The ids of the carried-over records in folder `folderId`. */
  readonly carriedOverIn: (folderId: string) => readonly number[];
  /** The folders that still hold carried-over records. */
  readonly carriedOverFolders: () => readonly string[];
}

/** The in-memory search index: records by message id, each prepared for searching. */
export const createMessageIndex = (): MessageIndex => {
  const byId = new Map<number, PreparedEntry>();
  let version = 0;
  let cached: IndexSnapshot | null = null;
  const changes = createEmitter<IndexChange>();
  // The carried-over records (see isCarriedOver), by folder and Message-ID.
  const carried = new Map<string, Map<string, Set<number>>>();

  const carry = ({ id, folderId = "", headerMessageId }: MessageRecord): void => {
    const inFolder = carried.get(folderId) ?? new Map<string, Set<number>>();
    carried.set(folderId, inFolder);
    inFolder.set(headerMessageId, (inFolder.get(headerMessageId) ?? new Set()).add(id));
  };

  const drop = ({ id, folderId = "", headerMessageId }: MessageRecord): void => {
    const inFolder = carried.get(folderId);
    const ids = inFolder?.get(headerMessageId);
    ids?.delete(id);
    if (ids?.size === 0) inFolder?.delete(headerMessageId);
    if (inFolder?.size === 0) carried.delete(folderId);
  };

  const changed = (): void => {
    version++;
    cached = null;
  };

  return {
    upsert(records) {
      if (records.length === 0) return;
      for (const record of records) {
        const old = byId.get(record.id)?.record;
        if (old && isCarriedOver(old.id)) drop(old);
        if (isCarriedOver(record.id)) carry(record);
        byId.set(record.id, prepare(record));
      }
      changed();
      changes.emit({ upserted: records, removed: [] });
    },
    remove(ids) {
      const removed = ids.filter((id) => {
        const record = byId.get(id)?.record;
        if (record && isCarriedOver(id)) drop(record);
        return byId.delete(id);
      });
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
    twinsOf: (records) =>
      records.flatMap(({ folderId = "", headerMessageId }) => [...(carried.get(folderId)?.get(headerMessageId) ?? [])]),
    carriedOverIn: (folderId) => [...(carried.get(folderId)?.values() ?? [])].flatMap((ids) => [...ids]),
    carriedOverFolders: () => [...carried.keys()],
  };
};
