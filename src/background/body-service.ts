// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the body index (core/body-index.ts) complete: loads the stored words
// of every message text, reads the text of the messages the header index has
// but the body index lacks (newest first, a few at a time, so Thunderbird stays
// responsive), and drops texts whose message is gone. Texts are keyed by the
// Message-ID header, so they survive Thunderbird restarts: only new mail has
// to be read again. Texts stored by an older way of reading (before
// attachments were recorded, or before PDF attachments were read, if they have
// one) are read once more, after all unread messages.
//
// The texts of PDF attachments are indexed as words of the message, and
// stored with its text, so a snippet can show the file a word was found in.
//
// At start the body index is restored from its stored snapshot if there is
// one, instead of being rebuilt from the words of every text (seconds on 100k
// messages). A new snapshot is stored a little after reading stops.
//
// It follows every record of the header index (~100k) as it changes, in Maps
// and Sets changed in place (see eslint.config.ts).

import { cell } from "../core/cell.ts";
import { createBodyIndex, tokenize, type BodyIndex, type IndexEntry } from "../core/body-index.ts";
import { fold } from "../core/normalize.ts";
import { isCarriedOver, type MessageRecord } from "../core/record.ts";
import type { SearchResult } from "../core/search.ts";
import { hasPhrase } from "../core/phrase.ts";
import { snippet, type Snippet } from "../core/snippet.ts";
import type { HeaderStatus, IndexState, TextStatus } from "../protocol.ts";
import type { Messenger } from "../thunderbird.ts";
import { mapLimit, sleep, withTimeout } from "./async.ts";
import { isPdfName, PDF_BUDGET_MS, readMessage, type MessageText } from "./body-text.ts";
import { createEmitter } from "./emitter.ts";
import type { Log } from "./labels.ts";
import type { IndexChange, MessageIndex } from "./message-index.ts";
import type { PdfReader } from "./pdf-text.ts";
import {
  MAX_STORED_TEXT,
  type BodyText,
  type FileText,
  type StoredBody,
  type StoredTokens,
  type Store,
} from "./store.ts";

/** Texts kept in memory for snippets, folded for matching: typing on shows mostly the same results. */
const SNIPPET_CACHE_SIZE = 200;
/** ...and at most this many characters of them in all, a message's attachments included (~8 MB). */
const SNIPPET_CACHE_CHARS = 2_000_000;
/** What an attachment without a name is called in snippets and the preview. */
const UNNAMED_FILE = "attachment";
const MS_PER_SECOND = 1000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_PAUSE_MS = 25;
/** A snapshot of the body index is stored this long after reading stops, if it changed. */
const SNAPSHOT_DELAY_MS = 3000;

/**
 * Reading one message may hang (e.g. IMAP); give up on it after this long.
 * Its PDF attachments get PDF_BUDGET_MS of it: the rest is for the message itself.
 */
const MESSAGE_TIMEOUT_MS = 20_000;
export const READ_TIMEOUT_MS = PDF_BUDGET_MS + MESSAGE_TIMEOUT_MS;

/**
 * The way texts are read now; rows stored by an older one may be read again.
 * 0: stored while a PDF of it could not be read. 1: attachment names recorded
 * (rows without a version). 2: PDF attachments read.
 */
export const TEXT_VERSION = 2;
export const PDFS_UNREAD = 0;
const FIRST_VERSION = 1;

/** Whether a stored text is to be read again: a PDF of it was not read then. */
const isStale = ({ attachments, version = FIRST_VERSION }: StoredTokens): boolean =>
  version === PDFS_UNREAD || (version < TEXT_VERSION && (attachments?.some(isPdfName) ?? false));

/** A stored or freshly read text as the body index takes it. */
const indexEntry = (row: StoredTokens): IndexEntry =>
  row.attachments ? [row.key, row.tokens, row.attachments, isStale(row)] : [row.key, row.tokens];

/** The distinct words of a message text and of its attachments' texts. */
const wordsOf = (text: string, files: readonly FileText[]): readonly string[] =>
  files.length ? [...new Set([text, ...files.map((file) => file.text)].flatMap(tokenize))] : tokenize(text);

/** One text of a message, folded for matching: its own (no `file`), or an attachment's. */
interface Section {
  readonly text: string;
  readonly norm: string;
  /** The attachment's name, as shown. */
  readonly file?: string;
}

/** The texts of a message, its own first. */
type Sections = readonly Section[];

const sectionsOf = ({ text, files = [] }: BodyText): Sections => [
  { text, norm: fold(text) },
  ...files.map((file) => ({ text: file.text, norm: fold(file.text), file: file.name || UNNAMED_FILE })),
];

const lengthOf = (sections: Sections): number => sections.reduce((sum, { text }) => sum + text.length, 0);

/** The texts of a message as the preview shows them: its own, then each file's under its name. */
const joined = (sections: Sections): string =>
  sections
    .map(({ text, file }) => (file === undefined ? text : `📎 ${file}\n${text}`))
    .filter(Boolean)
    .join("\n\n");

/** What the text service needs of the index service (background/service.ts). */
export interface HeaderService {
  readonly index: Pick<MessageIndex, "snapshot" | "subscribe">;
  readonly status: () => HeaderStatus;
  readonly subscribe: (fn: () => void) => () => void;
}

export interface BodyService {
  readonly index: BodyIndex;
  readonly status: () => TextStatus;
  readonly subscribe: (fn: (status: TextStatus) => void) => () => void;
  /**
   * Load the stored texts; resolves once they are loaded. Then read the missing
   * ones in the background, now and whenever the headers change (see idle()).
   * Loading goes batch by batch, yielding in between, so searches are answered meanwhile.
   */
  readonly start: () => Promise<void>;
  /** Apply a change of `readsText`: forget the texts it now rejects, read the ones it now accepts. */
  readonly refilter: () => Promise<void>;
  /** Resolves when no text is being read. */
  readonly idle: () => Promise<void>;
  /** Snippets of the texts of `results` that matched there, by record id. */
  readonly snippets: (results: readonly SearchResult[]) => Promise<ReadonlyMap<number, Snippet>>;
  /**
   * The ids of the results whose text lacks one of their `bodyPhrases`, its
   * words next to each other. A result whose text is not stored is kept.
   */
  readonly phraseMisses: (results: readonly SearchResult[]) => Promise<ReadonlySet<number>>;
  /**
   * The stored text for Message-ID `key`, then those of its attachments, or
   * null; `truncated` if only the start of one is stored.
   */
  readonly storedText: (key: string) => Promise<StoredText | null>;
}

export interface StoredText {
  readonly text: string;
  readonly truncated: boolean;
}

export interface BodyServiceOptions {
  readonly api: Pick<Messenger, "messages" | "messengerUtilities">;
  readonly store: Store;
  /** The index service: its index and status. */
  readonly headers: HeaderService;
  readonly index?: BodyIndex;
  /** Whether the text of a record's message may be read (the user can exclude folders); call refilter() when it changes. */
  readonly readsText?: (record: MessageRecord) => boolean;
  /** Reads the text of PDF attachments; without one they are not read. */
  readonly pdf?: PdfReader;
  readonly extract?: (id: number) => Promise<MessageText>;
  readonly concurrency?: number;
  readonly batchSize?: number;
  readonly pauseMs?: number;
  readonly readTimeoutMs?: number;
  readonly snapshotDelayMs?: number;
  readonly log?: Log;
  readonly info?: (message: string) => void;
}

interface SnapshotSaver {
  /** Store a snapshot of the index a while from now, if it changed by then. */
  readonly schedule: () => void;
  /** The index as it is now is stored (it was just restored from there). */
  readonly stored: () => void;
}

/**
 * Stores snapshots of `index` in `store`, `delayMs` after the last call of
 * schedule(), unless it is `busy()` or unchanged. If texts are being written,
 * it tries again later.
 */
const createSnapshotSaver = ({
  index,
  store,
  busy,
  delayMs = SNAPSHOT_DELAY_MS,
  log,
}: {
  readonly index: BodyIndex;
  readonly store: Store;
  readonly busy: () => boolean;
  readonly delayMs?: number | undefined;
  readonly log: Log;
}): SnapshotSaver => {
  // The index version the stored snapshot holds; -1 for none known.
  const storedVersion = cell(-1);
  const timer = cell<ReturnType<typeof setTimeout> | undefined>(undefined);

  const save = async (): Promise<void> => {
    if (busy() || index.version() === storedVersion.get()) return;
    const version = cell(-1);
    const saved = await store
      .saveBodySnapshot(() => {
        version.set(index.version());
        return index.snapshot();
      })
      .catch((error: unknown) => {
        log("[good-search] could not store the text index:", error);
        return true;
      });
    if (saved) storedVersion.set(version.get());
    else schedule();
  };

  const schedule = (): void => {
    clearTimeout(timer.get());
    timer.set(setTimeout(() => void save(), delayMs));
  };

  return {
    schedule,
    stored: () => {
      storedVersion.set(index.version());
    },
  };
};

export const createBodyService = ({
  api,
  store,
  headers,
  index = createBodyIndex(),
  readsText = () => true,
  pdf,
  extract = (id) => readMessage(api, id, { pdf }),
  concurrency = DEFAULT_CONCURRENCY,
  batchSize = DEFAULT_BATCH_SIZE,
  pauseMs = DEFAULT_PAUSE_MS,
  readTimeoutMs = READ_TIMEOUT_MS,
  snapshotDelayMs,
  log = console.warn,
  info = console.info,
}: BodyServiceOptions): BodyService => {
  const changes = createEmitter<TextStatus>();
  const failed = new Set<number>();
  let state: IndexState = "loading";
  let progress = { done: 0, total: 0 };
  let running: Promise<void> | null = null;
  // Asked to read again while reading: changes across awaits, so a cell.
  const again = cell(false);
  // Whether texts may be orphaned that only a full look at the header index finds
  // (stored ones whose message was deleted while Thunderbird was closed).
  let fullCleanUp = true;

  // Message-ID -> text, least recently used first.
  const snippetTexts = new Map<string, Sections>();
  let cachedChars = 0;
  const forget = (key: string): void => {
    const entry = snippetTexts.get(key);
    if (!entry) return;
    cachedChars -= lengthOf(entry);
    snippetTexts.delete(key);
  };
  const forgetTexts = (keys: readonly string[]): void => {
    keys.forEach(forget);
  };
  const rememberText = (key: string, entry: Sections): void => {
    forget(key);
    snippetTexts.set(key, entry);
    cachedChars += lengthOf(entry);
    // Drop the least recently used, but never the one just asked for.
    for (const oldest of snippetTexts.keys()) {
      if (oldest === key || (snippetTexts.size <= SNIPPET_CACHE_SIZE && cachedChars <= SNIPPET_CACHE_CHARS)) break;
      forget(oldest);
    }
  };

  /** The texts of `keys` that are stored. */
  const textsOf = async (keys: readonly string[]): Promise<ReadonlyMap<string, Sections>> => {
    const missing = keys.filter((key) => !snippetTexts.has(key));
    const loaded = missing.length ? await store.getBodyTexts(missing) : new Map<string, BodyText>();
    const textOf = (key: string): Sections | null => {
      const cached = snippetTexts.get(key);
      if (cached) return cached;
      const stored = loaded.get(key);
      return stored === undefined ? null : sectionsOf(stored);
    };
    const texts = new Map<string, Sections>();
    for (const key of keys) {
      const entry = textOf(key);
      if (!entry) continue;
      rememberText(key, entry);
      texts.set(key, entry);
    }
    return texts;
  };

  /** Drop texts from the index and the store. */
  const dropTexts = async (keys: readonly string[]): Promise<void> => {
    index.removeAll(keys);
    forgetTexts(keys);
    await store.deleteBodies(keys);
  };

  const status = (): TextStatus => ({ state, ...progress });
  const notify = (): void => {
    changes.emit(status());
  };

  const keyOf = (record: MessageRecord): string => record.headerMessageId;

  // What the header index holds, kept up to date from its changes instead of
  // scanning it on every change: the records whose text may be read
  // (`wanted`), by id and by Message-ID, and the Message-IDs that may still need
  // reading (`pending`; checked again when read, so it may hold too many).
  const wanted = new Map<number, MessageRecord>();
  const idsByKey = new Map<string, Set<number>>();
  const pending = new Set<string>();
  // Message-IDs that lost their last wanted record: their texts may be gone.
  const orphans = new Set<string>();

  const isWanted = (record: MessageRecord): boolean =>
    Boolean(keyOf(record)) && !record.headersOnly && readsText(record);
  const needsRead = (key: string): boolean => !index.has(key) || index.isStale(key);

  const unwant = (id: number): void => {
    const record = wanted.get(id);
    if (!record) return;
    wanted.delete(id);
    const key = keyOf(record);
    const ids = idsByKey.get(key);
    ids?.delete(id);
    if (ids?.size) return;
    idsByKey.delete(key);
    orphans.add(key);
  };

  const track = (record: MessageRecord): void => {
    unwant(record.id);
    if (!isWanted(record)) return;
    const key = keyOf(record);
    wanted.set(record.id, record);
    const ids = idsByKey.get(key) ?? new Set<number>();
    ids.add(record.id);
    idsByKey.set(key, ids);
    orphans.delete(key);
    if (needsRead(key)) pending.add(key);
  };

  const followHeaders = ({ upserted, removed }: IndexChange): void => {
    upserted.forEach(track);
    removed.forEach(unwant);
  };

  /** Track every record of the header index from scratch: at start, and when `readsText` changes. */
  const trackAll = (): void => {
    [...wanted.keys()].forEach(unwant);
    orphans.clear();
    headers.index.snapshot().entries.forEach(({ record }) => {
      track(record);
    });
  };

  /**
   * The record to read for a pending Message-ID, if it needs reading: any of its
   * messages not failed this session. Carried-over records name no message yet:
   * their text is read once the crawl has given them their current id.
   */
  const recordToRead = (key: string): MessageRecord | undefined => {
    const ids = idsByKey.get(key);
    if (!ids || !needsRead(key)) return undefined;
    const id = [...ids].find((candidate) => !isCarriedOver(candidate) && !failed.has(candidate));
    return id === undefined ? undefined : wanted.get(id);
  };

  /** Messages whose text is missing, then those stored without attachments; each newest first, one per Message-ID. */
  const missing = (): readonly MessageRecord[] => {
    const keys = [...pending];
    pending.clear();
    const todo = keys
      .map((key) => ({ key, record: recordToRead(key) }))
      .filter((item): item is { key: string; record: MessageRecord } => item.record !== undefined);
    const newestFirst = (a: MessageRecord, b: MessageRecord): number => b.date - a.date;
    const unread = todo.filter(({ key }) => !index.has(key)).map(({ record }) => record);
    const stale = todo.filter(({ key }) => index.has(key)).map(({ record }) => record);
    return [...unread.sort(newestFirst), ...stale.sort(newestFirst)];
  };

  const read = async (record: MessageRecord): Promise<StoredBody | null> => {
    try {
      const { text: full, attachments, files, incomplete } = await withTimeout(extract(record.id), readTimeoutMs);
      const text = full.slice(0, MAX_STORED_TEXT);
      // Stored all the same, to be read again next session for the PDFs missed.
      if (incomplete) failed.add(record.id);
      const version = incomplete ? PDFS_UNREAD : TEXT_VERSION;
      return { key: keyOf(record), tokens: wordsOf(text, files), text, files, attachments, version };
    } catch (error) {
      failed.add(record.id);
      // Another message with the same Message-ID may still be readable.
      pending.add(keyOf(record));
      log(`[good-search] could not read the text of message ${record.id}:`, error);
      return null;
    }
  };

  /**
   * Once the header index is complete, forget the texts of messages that are
   * gone: those that lost their last record since, or after a start or a
   * change of `readsText`, every one the header index does not have.
   */
  const cleanUp = async (): Promise<void> => {
    if (headers.status().state !== "ready") return;
    const candidates = fullCleanUp ? index.keys() : [...orphans];
    fullCleanUp = false;
    orphans.clear();
    const gone = candidates.filter((key) => !idsByKey.has(key) && index.has(key));
    if (gone.length) await dropTexts(gone);
  };

  /**
   * Read one batch of texts and store the ones still needed. Records no longer
   * wanted (Text turned off, message gone) are skipped, before and after reading.
   */
  const readBatch = async (batch: readonly MessageRecord[]): Promise<void> => {
    const stillWanted = batch.filter((record) => wanted.has(record.id));
    const bodies = (await mapLimit(stillWanted, concurrency, read)).filter((body) => body !== null);
    const fresh = bodies.filter((body) => idsByKey.has(body.key) && needsRead(body.key));
    if (fresh.length === 0) return;
    forgetTexts(fresh.map((body) => body.key));
    await store.putBodies(fresh);
    index.addAll(fresh.map(indexEntry));
  };

  const drain = async (): Promise<void> => {
    const todo = missing();
    progress = { done: idsByKey.size - todo.length, total: idsByKey.size };
    if (todo.length) {
      state = "indexing";
      notify();
      info(`[good-search] reading the text of ${todo.length} messages (${progress.done} of ${progress.total} done)`);
    }
    const started = Date.now();
    for (let i = 0; i < todo.length; i += batchSize) {
      const batch = todo.slice(i, i + batchSize);
      await readBatch(batch);
      progress = { ...progress, done: Math.min(progress.total, progress.done + batch.length) };
      notify();
      if (pauseMs) await sleep(pauseMs);
    }
    if (todo.length) {
      const seconds = Math.round((Date.now() - started) / MS_PER_SECOND);
      info(`[good-search] read ${todo.length} texts in ${seconds} s; ${failed.size} unreadable this session`);
      index.pack();
    }
    await cleanUp();
  };

  /** Drain until nothing is pending and no new reading was asked for meanwhile. */
  const drainAll = async (): Promise<void> => {
    again.set(false);
    await drain().catch((error: unknown) => {
      log("[good-search] text indexing failed:", error);
    });
    if (again.get() || pending.size > 0) await drainAll();
  };

  const snapshots = createSnapshotSaver({
    index,
    store,
    busy: () => running !== null,
    delayMs: snapshotDelayMs,
    log,
  });

  /** Read what is missing; if called while reading, look again afterwards. */
  const kick = (): Promise<void> => {
    if (state === "loading") return Promise.resolve();
    if (running) {
      again.set(true);
      return running;
    }
    running = drainAll().finally(() => {
      running = null;
      state = "ready";
      notify();
      snapshots.schedule();
    });
    return running;
  };

  /** Restore the index from its stored snapshot; false if there is no valid one. */
  const restoreSnapshot = async (): Promise<boolean> => {
    const started = Date.now();
    const snapshot = await store.loadBodySnapshot().catch((error: unknown) => {
      log("[good-search] could not load the stored text index:", error);
      return undefined;
    });
    if (snapshot === undefined || !index.restore(snapshot)) return false;
    snapshots.stored();
    progress = { done: index.size(), total: 0 };
    notify();
    info(`[good-search] loaded the text index of ${index.size()} messages in ${Date.now() - started} ms`);
    return true;
  };

  /** Load the stored words of every text into the index: from the snapshot, else text by text. */
  const loadStored = async (): Promise<void> => {
    if (await restoreSnapshot()) return;
    try {
      for await (const batch of store.loadBodyTokens()) {
        index.addAll(batch.map(indexEntry));
        progress = { done: index.size(), total: 0 };
        notify();
        await sleep(0);
      }
      index.pack();
    } catch (error) {
      log("[good-search] could not load message texts:", error);
    }
  };

  return {
    index,
    status,
    subscribe: changes.subscribe,

    async start() {
      notify();
      await loadStored();
      state = "ready";
      trackAll();
      headers.index.subscribe(followHeaders);
      headers.subscribe(() => void kick());
      void kick();
    },

    async refilter() {
      const keys = headers.index
        .snapshot()
        .entries.map(({ record }) => ({ key: keyOf(record), allowed: readsText(record) }))
        .filter(({ key }) => key);
      const allowed = new Set(keys.filter((item) => item.allowed).map(({ key }) => key));
      const drop = [...new Set(keys.filter((item) => !item.allowed).map(({ key }) => key))].filter(
        (key) => !allowed.has(key) && index.has(key),
      );
      if (drop.length) await dropTexts(drop);
      trackAll();
      fullCleanUp = true;
      void kick();
    },

    async idle() {
      while (running) await running;
    },

    async storedText(key) {
      const sections = (await textsOf([key])).get(key);
      if (!sections) return null;
      return { text: joined(sections), truncated: sections.some(({ text }) => text.length >= MAX_STORED_TEXT) };
    },

    async phraseMisses(results) {
      const checked = results.filter((result) => result.bodyPhrases.length && keyOf(result.record));
      if (checked.length === 0) return new Set();
      const texts = await textsOf([...new Set(checked.map((result) => keyOf(result.record)))]);
      const misses = ({ record, bodyPhrases }: SearchResult): boolean => {
        const sections = texts.get(keyOf(record));
        if (sections === undefined) return false;
        // Each phrase within one text: the message's or an attachment's.
        return !bodyPhrases.every((phrase) => sections.some(({ norm }) => hasPhrase(norm, phrase)));
      };
      return new Set(checked.filter(misses).map(({ record }) => record.id));
    },

    async snippets(results) {
      const matched = results.filter((result) => result.bodyTerms.length && keyOf(result.record));
      if (matched.length === 0) return new Map();
      const texts = await textsOf([...new Set(matched.map((result) => keyOf(result.record)))]);
      // From the message text if a term matches there, else from the first attachment one does.
      const snippetOf = ({ record, bodyTerms }: SearchResult): Snippet | null => {
        for (const { text, norm, file } of texts.get(keyOf(record)) ?? []) {
          const found = snippet(text, bodyTerms, undefined, norm);
          if (found) return file === undefined ? found : { ...found, file };
        }
        return null;
      };
      return new Map(
        matched.flatMap((result) => {
          const found = snippetOf(result);
          return found ? [[result.record.id, found] as const] : [];
        }),
      );
    },
  };
};
