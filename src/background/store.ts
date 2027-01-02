// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IndexedDB persistence for the index, and a marker in storage.session telling
// whether the stored index belongs to the running Thunderbird session. If not,
// its records are carried over under new ids (see isCarriedOver in core/record.ts).
//
// Message text is kept apart, keyed by the Message-ID header, so it outlives
// the session: `bodyTokens` holds each message's words and attachment names
// (loaded at start-up to build the body index), `bodyTexts` its text (read
// only for snippets), with the texts of its PDF attachments. Rows stored
// before attachments were recorded lack them; `version` tells which way of
// reading stored a row (see TEXT_VERSION in body-service.ts).
// `bodySnapshot` holds the body index built from them, to load instead of
// rebuilding it. Every write of texts deletes it in the same transaction, so a
// snapshot there always matches the texts.

import { cell } from "../core/cell.ts";
import type { MessageRecord } from "../core/record.ts";
import type { StorageArea } from "../thunderbird.ts";
import { foldSharpS } from "../core/normalize.ts";

const DB_NAME = "good-search";
// Version 3 drops the texts stored before: they may hold the decrypted text of
// encrypted mail. They are read again, without decrypting (body-text.ts).
// Version 4 adds the snapshot of the body index.
const DB_VERSION = 4;
const RECORDS = "records";
const META = "meta";
const BODY_TOKENS = "bodyTokens";
const BODY_TEXTS = "bodyTexts";
const BODY_SNAPSHOT = "bodySnapshot";
const SNAPSHOT_KEY = "index";
const SESSION_KEY = "indexSession";
/** Databases older than this hold texts that may be decrypted: they are dropped (see DB_VERSION). */
const FIRST_VERSION_WITHOUT_DECRYPTED_TEXT = 3;
const DEFAULT_TOKEN_BATCH = 2000;

/** A stored text, the message's or an attachment's, is cut to this many characters. */
export const MAX_STORED_TEXT = 20_000;

/** The text of an attached file, and its name. */
export interface FileText {
  readonly name: string;
  readonly text: string;
}

/** The stored words of a message text; `attachments` is missing in rows stored before they were recorded. */
export interface StoredTokens {
  readonly key: string;
  readonly tokens: readonly string[];
  readonly attachments?: readonly string[] | undefined;
  /** The way of reading that stored it; missing in rows stored before versions were recorded. */
  readonly version?: number | undefined;
}

/** A stored message text, and the texts of its attachments (see MessageText in body-text.ts). */
export interface BodyText {
  readonly text: string;
  readonly files?: readonly FileText[] | undefined;
}

/** A freshly read message text, as it is stored. */
export interface StoredBody {
  readonly key: string;
  readonly tokens: readonly string[];
  readonly text: string;
  readonly files: readonly FileText[];
  readonly attachments: readonly string[];
  readonly version: number;
}

export interface Store {
  readonly loadAll: () => Promise<readonly MessageRecord[]>;
  /** Store `records` and delete the records `replaced`, in one transaction. */
  readonly putAll: (records: readonly MessageRecord[], replaced?: readonly number[]) => Promise<void>;
  readonly deleteIds: (ids: readonly number[]) => Promise<void>;
  /** Forget the records and the meta data; message texts are kept. */
  readonly clear: () => Promise<void>;
  /** Replace the records with `records` and forget the meta data, in one transaction. */
  readonly replaceAll: (records: readonly MessageRecord[]) => Promise<void>;
  readonly getMeta: (key: string) => Promise<unknown>;
  readonly setMeta: (key: string, value: unknown) => Promise<void>;
  /** The words of every stored message text, in batches. */
  readonly loadBodyTokens: (batchSize?: number) => AsyncGenerator<readonly StoredTokens[], void, undefined>;
  readonly putBodies: (bodies: readonly StoredBody[]) => Promise<void>;
  readonly deleteBodies: (keys: readonly string[]) => Promise<void>;
  /** The stored texts of the keys that have one. */
  readonly getBodyTexts: (keys: readonly string[]) => Promise<ReadonlyMap<string, BodyText>>;
  /** The stored snapshot of the body index, if there is one: whatever was stored. */
  readonly loadBodySnapshot: () => Promise<unknown>;
  /**
   * Store the snapshot `capture` gives, unless texts are being written: then
   * it would miss them, and false is returned (try again later). `capture` is
   * called right before the snapshot is written, so writes after it delete it.
   */
  readonly saveBodySnapshot: (capture: () => unknown) => Promise<boolean>;
}

/** Whether the stored index belongs to this session, and claiming it for this session. */
export interface SessionMarker {
  readonly isCurrent: () => Promise<boolean>;
  readonly claim: () => Promise<void>;
}

/** A row as stored in `bodyTokens`: the words joined by spaces, which loads much faster than an array. */
interface TokenRow {
  readonly key: string;
  readonly tokens?: string;
  readonly attachments?: readonly string[];
  readonly version?: number;
}

/**
 * The words of a stored row. Rows stored before ß was spelled out as "ss" are
 * folded here (see fold() in core/normalize.ts), so their texts need not be
 * read again; two words that fold into one ("grüsse", "grüße") are kept once.
 */
export const storedWords = (tokens: string | undefined): readonly string[] => {
  if (!tokens) return [];
  const folded = foldSharpS(tokens);
  return folded === tokens ? tokens.split(" ") : [...new Set(folded.split(" "))];
};

interface TextRow extends BodyText {
  readonly key: string;
}

const promised = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => {
      resolve(request.result);
    });
    request.addEventListener("error", () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    });
  });

const createMissingStores = (db: IDBDatabase): void => {
  if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "id" });
  if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
  if (!db.objectStoreNames.contains(BODY_TOKENS)) db.createObjectStore(BODY_TOKENS, { keyPath: "key" });
  if (!db.objectStoreNames.contains(BODY_TEXTS)) db.createObjectStore(BODY_TEXTS, { keyPath: "key" });
  if (!db.objectStoreNames.contains(BODY_SNAPSHOT)) db.createObjectStore(BODY_SNAPSHOT);
};

const openDatabase = (indexedDB: IDBFactory): Promise<IDBDatabase> => {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.addEventListener("upgradeneeded", ({ oldVersion }) => {
    const db = request.result;
    if (oldVersion < FIRST_VERSION_WITHOUT_DECRYPTED_TEXT) {
      [BODY_TOKENS, BODY_TEXTS]
        .filter((name) => db.objectStoreNames.contains(name))
        .forEach((name) => {
          db.deleteObjectStore(name);
        });
    }
    createMissingStores(db);
  });
  return promised(request);
};

/** Resolves when `tx` has committed. */
const committed = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    const failed = (): void => {
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    };
    tx.addEventListener("complete", () => {
      resolve();
    });
    tx.addEventListener("error", failed);
    tx.addEventListener("abort", failed);
  });

export const createIdbStore = (indexedDB: IDBFactory = globalThis.indexedDB): Store => {
  const db = cell<Promise<IDBDatabase> | null>(null);
  const database = (): Promise<IDBDatabase> => {
    const opened = db.get() ?? openDatabase(indexedDB);
    db.set(opened);
    return opened;
  };

  /** Run `work` on the stores `names` in one transaction; resolves when it has committed. */
  const transaction = async (
    names: readonly string[],
    mode: IDBTransactionMode,
    work: (stores: readonly IDBObjectStore[]) => void,
  ): Promise<void> => {
    const tx = (await database()).transaction([...names], mode);
    work(names.map((name) => tx.objectStore(name)));
    await committed(tx);
  };

  /** One request on store `name`; resolves to its result once the transaction has committed. */
  const request = async <T>(
    name: string,
    mode: IDBTransactionMode,
    make: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const tx = (await database()).transaction(name, mode);
    const result = promised(make(tx.objectStore(name)));
    await committed(tx);
    return result;
  };

  // Text writes not yet committed: a snapshot taken meanwhile would miss them.
  const writing = cell(0);
  /** Write texts with `work`, and delete the snapshot in the same transaction. */
  const writeBodies = async (work: (tokens: IDBObjectStore, texts: IDBObjectStore) => void): Promise<void> => {
    writing.update((count) => count + 1);
    try {
      await transaction([BODY_TOKENS, BODY_TEXTS, BODY_SNAPSHOT], "readwrite", ([tokens, texts, snapshot]) => {
        if (!tokens || !texts || !snapshot) return;
        work(tokens, texts);
        snapshot.delete(SNAPSHOT_KEY);
      });
    } finally {
      writing.update((count) => count - 1);
    }
  };

  /** The stored token rows after `after` (all from the start if undefined), batch by batch. */
  const tokenBatches = async function* (
    batchSize: number,
    after?: IDBValidKey,
  ): AsyncGenerator<readonly StoredTokens[], void, undefined> {
    const range = after === undefined ? null : IDBKeyRange.lowerBound(after, true);
    const rows = (await request(BODY_TOKENS, "readonly", (store) => store.getAll(range, batchSize))) as TokenRow[];
    const last = rows.at(-1);
    if (!last) return;
    yield rows.map(({ key, tokens, attachments, version }) => ({
      key,
      tokens: storedWords(tokens),
      attachments,
      version,
    }));
    if (rows.length === batchSize) yield* tokenBatches(batchSize, last.key);
  };

  return {
    loadAll: async () =>
      (await request(RECORDS, "readonly", (records) => records.getAll())) as readonly MessageRecord[],
    putAll: (list, replaced = []) =>
      transaction([RECORDS], "readwrite", ([records]) => {
        list.forEach((record) => records?.put(record));
        replaced.forEach((id) => records?.delete(id));
      }),
    deleteIds: (ids) =>
      transaction([RECORDS], "readwrite", ([records]) => {
        ids.forEach((id) => records?.delete(id));
      }),
    clear: () =>
      transaction([RECORDS, META], "readwrite", (stores) => {
        stores.forEach((store) => store.clear());
      }),
    replaceAll: (list) =>
      transaction([RECORDS, META], "readwrite", ([records, meta]) => {
        records?.clear();
        meta?.clear();
        list.forEach((record) => records?.put(record));
      }),
    getMeta: (key) => request(META, "readonly", (meta) => meta.get(key) as IDBRequest<unknown>),
    setMeta: async (key, value) => {
      await request(META, "readwrite", (meta) => meta.put(value, key));
    },
    loadBodyTokens: (batchSize = DEFAULT_TOKEN_BATCH) => tokenBatches(batchSize),
    putBodies: (list) =>
      writeBodies((tokens, texts) => {
        list.forEach(({ key, tokens: words, text, files, attachments, version }) => {
          tokens.put({ key, tokens: words.join(" "), attachments, version });
          // Rows stay small: most messages have no attachment text.
          texts.put(files.length ? { key, text, files } : { key, text });
        });
      }),
    deleteBodies: (keys) =>
      writeBodies((tokens, texts) => {
        keys.forEach((key) => {
          tokens.delete(key);
          texts.delete(key);
        });
      }),
    loadBodySnapshot: () =>
      request(BODY_SNAPSHOT, "readonly", (store) => store.get(SNAPSHOT_KEY) as IDBRequest<unknown>),
    saveBodySnapshot: async (capture) => {
      const opened = await database();
      // Synchronous from here to put(): no write can start in between.
      if (writing.get() > 0) return false;
      const tx = opened.transaction(BODY_SNAPSHOT, "readwrite");
      tx.objectStore(BODY_SNAPSHOT).put(capture(), SNAPSHOT_KEY);
      await committed(tx);
      return true;
    },
    getBodyTexts: async (keys) => {
      const tx = (await database()).transaction(BODY_TEXTS, "readonly");
      const store = tx.objectStore(BODY_TEXTS);
      const rows = Promise.all(keys.map((key) => promised(store.get(key) as IDBRequest<TextRow | undefined>)));
      await committed(tx);
      return new Map(
        (await rows).filter((row) => row !== undefined).map(({ key, text, files }) => [key, { text, files }]),
      );
    },
  };
};

/** storage.session is wiped when Thunderbird quits, so a marker there identifies the session. */
export const createSessionMarker = (sessionStorage: StorageArea | undefined): SessionMarker => ({
  isCurrent: async () => Boolean(sessionStorage && (await sessionStorage.get(SESSION_KEY))[SESSION_KEY]),
  claim: async () => {
    await sessionStorage?.set({ [SESSION_KEY]: true });
  },
});
