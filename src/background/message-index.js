// SPDX-License-Identifier: AGPL-3.0-or-later

import { prepare } from "../core/search.js";
import { createEmitter } from "./emitter.js";

/**
 * The in-memory search index: records by message id, each prepared for searching.
 * snapshot() hands out an immutable `{version, entries}` view for search sessions.
 * subscribe(fn) reports each change as it happens, `{upserted: records, removed: ids}`,
 * so others can follow the index without scanning it.
 */
export const createMessageIndex = () => {
  const byId = new Map();
  let version = 0;
  let cached = null;
  const changes = createEmitter();

  const changed = () => {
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
