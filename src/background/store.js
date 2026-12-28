// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IndexedDB persistence for the index, and a marker in storage.session telling
// whether the stored index belongs to the running Thunderbird session.

const DB_NAME = "good-search";
const DB_VERSION = 1;
const RECORDS = "records";
const META = "meta";
const SESSION_KEY = "indexSession";

const promised = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const openDatabase = (indexedDB) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "id" });
    if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
  };
  return promised(request);
};

export const createIdbStore = (indexedDB = globalThis.indexedDB) => {
  let db = null;
  const database = async () => (db ??= await openDatabase(indexedDB));

  /** Run `work(stores)` in one transaction; resolves when it has committed. */
  const transaction = async (names, mode, work) => {
    const tx = (await database()).transaction(names, mode);
    const result = work(...names.map((name) => tx.objectStore(name)));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result instanceof IDBRequest ? result.result : result;
  };

  return {
    loadAll: () => transaction([RECORDS], "readonly", (records) => records.getAll()),
    putAll: (list) => transaction([RECORDS], "readwrite", (records) => list.forEach((r) => records.put(r))),
    deleteIds: (ids) => transaction([RECORDS], "readwrite", (records) => ids.forEach((id) => records.delete(id))),
    clear: () =>
      transaction([RECORDS, META], "readwrite", (records, meta) => {
        records.clear();
        meta.clear();
      }),
    getMeta: (key) => transaction([META], "readonly", (meta) => meta.get(key)),
    setMeta: (key, value) => transaction([META], "readwrite", (meta) => meta.put(value, key)),
  };
};

/** storage.session is wiped when Thunderbird quits, so a marker there identifies the session. */
export const createSessionMarker = (sessionStorage) => ({
  isCurrent: async () => Boolean(sessionStorage && (await sessionStorage.get(SESSION_KEY))[SESSION_KEY]),
  claim: async () => sessionStorage?.set({ [SESSION_KEY]: true }),
});
