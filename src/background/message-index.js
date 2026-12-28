// SPDX-License-Identifier: AGPL-3.0-or-later

import { prepare } from "../core/search.js";

/**
 * The in-memory search index: records by message id, each prepared for searching.
 * snapshot() hands out an immutable `{version, entries}` view for search sessions.
 */
export const createMessageIndex = () => {
  const byId = new Map();
  let version = 0;
  let cached = null;

  const changed = () => {
    version++;
    cached = null;
  };

  return {
    upsert(records) {
      if (records.length === 0) return;
      for (const record of records) byId.set(record.id, prepare(record));
      changed();
    },
    remove(ids) {
      let removed = false;
      for (const id of ids) removed = byId.delete(id) || removed;
      if (removed) changed();
    },
    patch(id, fields) {
      const entry = byId.get(id);
      if (!entry) return;
      byId.set(id, prepare({ ...entry.record, ...fields }));
      changed();
    },
    get: (id) => byId.get(id)?.record,
    size: () => byId.size,
    idsExcept: (seen) => [...byId.keys()].filter((id) => !seen.has(id)),
    snapshot() {
      cached ??= { version, entries: [...byId.values()] };
      return cached;
    },
  };
};
