// SPDX-License-Identifier: AGPL-3.0-or-later
//
// In-memory stand-ins for the IndexedDB store and the session marker.
// Tests look into `data`, `meta` and `bodies`, so they are plain Maps, and at
// `snapshot`: like the real store, writing texts deletes it.

import type { MessageRecord } from "../../src/core/record.ts";
import type { BodyText, SessionMarker, Store, StoredTokens } from "../../src/background/store.ts";

/** A stored text; texts stored before attachments were recorded lack them. */
export type FakeBody = StoredTokens & BodyText;

export interface FakeStore extends Store {
  readonly data: Map<number, MessageRecord>;
  readonly meta: Map<string, unknown>;
  readonly bodies: Map<string, FakeBody>;
  /** The stored snapshot of the body index, structured-cloned as IndexedDB would. */
  readonly snapshot: () => unknown;
  readonly snapshotsSaved: () => number;
}

const DEFAULT_TOKEN_BATCH = 2;

export const fakeStore = (
  records: readonly MessageRecord[] = [],
  meta: Readonly<Record<string, unknown>> = {},
  bodyList: readonly FakeBody[] = [],
  storedSnapshot?: unknown,
): FakeStore => {
  const data = new Map(records.map((record) => [record.id, record]));
  const metaMap = new Map(Object.entries(meta));
  const bodies = new Map(bodyList.map((body) => [body.key, body]));
  let snapshot = storedSnapshot;
  let saved = 0;
  return {
    data,
    meta: metaMap,
    bodies,
    snapshot: () => snapshot,
    snapshotsSaved: () => saved,
    loadBodySnapshot: () => Promise.resolve(structuredClone(snapshot)),
    saveBodySnapshot: (capture) => {
      snapshot = structuredClone(capture());
      saved++;
      return Promise.resolve(true);
    },
    async *loadBodyTokens(batchSize = DEFAULT_TOKEN_BATCH) {
      const all = [...bodies.values()].map(({ key, tokens, attachments, version }) => ({
        key,
        tokens: [...tokens],
        attachments,
        version,
      }));
      for (let i = 0; i < all.length; i += batchSize) {
        await Promise.resolve();
        yield all.slice(i, i + batchSize);
      }
    },
    putBodies: (list) => {
      list.forEach((body) => bodies.set(body.key, { ...body, tokens: [...body.tokens] }));
      snapshot = undefined;
      return Promise.resolve();
    },
    deleteBodies: (keys) => {
      keys.forEach((key) => bodies.delete(key));
      snapshot = undefined;
      return Promise.resolve();
    },
    getBodyTexts: (keys) =>
      Promise.resolve(
        new Map(
          keys.flatMap((key) => {
            const body = bodies.get(key);
            return body ? [[key, { text: body.text, files: body.files }] as const] : [];
          }),
        ),
      ),
    loadAll: () => Promise.resolve([...data.values()]),
    putAll: (list, replaced = []) => {
      list.forEach((record) => data.set(record.id, record));
      replaced.forEach((id) => data.delete(id));
      return Promise.resolve();
    },
    deleteIds: (ids) => {
      ids.forEach((id) => data.delete(id));
      return Promise.resolve();
    },
    clear: () => {
      data.clear();
      metaMap.clear();
      return Promise.resolve();
    },
    replaceAll: (list) => {
      data.clear();
      metaMap.clear();
      list.forEach((record) => data.set(record.id, record));
      return Promise.resolve();
    },
    getMeta: (key) => Promise.resolve(metaMap.get(key)),
    setMeta: (key, value) => {
      metaMap.set(key, value);
      return Promise.resolve();
    },
  };
};

export const fakeSession = (current = false): SessionMarker => {
  let claimed = current;
  return {
    isCurrent: () => Promise.resolve(claimed),
    claim: () => {
      claimed = true;
      return Promise.resolve();
    },
  };
};
