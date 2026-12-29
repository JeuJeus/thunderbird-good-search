// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IndexedDB persistence for the index, and a marker in storage.session telling
// whether the stored index belongs to the running Thunderbird session.
//
// Message text is kept apart, keyed by the Message-ID header, so it outlives
// the session: `bodyTokens` holds each message's words and attachment names
// (loaded at start-up to build the body index), `bodyTexts` its text (read
// only for snippets). Rows stored before attachments were recorded lack them.

const DB_NAME = "good-search";
// Version 3 drops the texts stored before: they may hold the decrypted text of
// encrypted mail. They are read again, without decrypting (body-text.js).
const DB_VERSION = 3;
const RECORDS = "records";
const META = "meta";
const BODY_TOKENS = "bodyTokens";
const BODY_TEXTS = "bodyTexts";
const SESSION_KEY = "indexSession";
/** Databases older than this hold texts that may be decrypted: they are dropped (see DB_VERSION). */
const FIRST_VERSION_WITHOUT_DECRYPTED_TEXT = 3;

const promised = (request) =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const openDatabase = (indexedDB) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = ({ oldVersion }) => {
    const db = request.result;
    if (oldVersion < FIRST_VERSION_WITHOUT_DECRYPTED_TEXT) {
      for (const name of [BODY_TOKENS, BODY_TEXTS]) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
    }
    if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "id" });
    if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    if (!db.objectStoreNames.contains(BODY_TOKENS)) db.createObjectStore(BODY_TOKENS, { keyPath: "key" });
    if (!db.objectStoreNames.contains(BODY_TEXTS)) db.createObjectStore(BODY_TEXTS, { keyPath: "key" });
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
    putAll: (list) => transaction([RECORDS], "readwrite", (records) => list.forEach((record) => records.put(record))),
    deleteIds: (ids) => transaction([RECORDS], "readwrite", (records) => ids.forEach((id) => records.delete(id))),
    clear: () =>
      transaction([RECORDS, META], "readwrite", (records, meta) => {
        records.clear();
        meta.clear();
      }),
    getMeta: (key) => transaction([META], "readonly", (meta) => meta.get(key)),
    setMeta: (key, value) => transaction([META], "readwrite", (meta) => meta.put(value, key)),

    /** The words of every stored message text, in batches of `[{key, tokens: string[], attachments?: string[]}]`. */
    async *loadBodyTokens(batchSize = 2000) {
      let after;
      for (;;) {
        const range = after === undefined ? null : IDBKeyRange.lowerBound(after, true);
        const rows = await transaction([BODY_TOKENS], "readonly", (tokens) => tokens.getAll(range, batchSize));
        if (rows.length === 0) return;
        yield rows.map(({ key, tokens, attachments }) => ({
          key,
          tokens: tokens ? tokens.split(" ") : [],
          attachments,
        }));
        if (rows.length < batchSize) return;
        after = rows.at(-1).key;
      }
    },
    /** Store `[{key, tokens: string[], text, attachments: string[]}]`. */
    putBodies: (list) =>
      transaction([BODY_TOKENS, BODY_TEXTS], "readwrite", (tokens, texts) =>
        list.forEach(({ key, tokens: words, text, attachments }) => {
          tokens.put({ key, tokens: words.join(" "), attachments });
          texts.put({ key, text });
        }),
      ),
    deleteBodies: (keys) =>
      transaction([BODY_TOKENS, BODY_TEXTS], "readwrite", (tokens, texts) =>
        keys.forEach((key) => {
          tokens.delete(key);
          texts.delete(key);
        }),
      ),
    /** Map of key to text, for the keys that have one. */
    getBodyTexts: async (keys) => {
      const requests = await transaction([BODY_TEXTS], "readonly", (texts) => keys.map((key) => texts.get(key)));
      return new Map(
        requests
          .map((request) => request.result)
          .filter(Boolean)
          .map(({ key, text }) => [key, text]),
      );
    },
  };
};

/** storage.session is wiped when Thunderbird quits, so a marker there identifies the session. */
export const createSessionMarker = (sessionStorage) => ({
  isCurrent: async () => Boolean(sessionStorage && (await sessionStorage.get(SESSION_KEY))[SESSION_KEY]),
  claim: async () => sessionStorage?.set({ [SESSION_KEY]: true }),
});
