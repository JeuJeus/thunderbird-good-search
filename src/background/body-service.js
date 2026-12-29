// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the body index (core/body-index.js) complete: loads the stored words
// of every message text, reads the text of the messages the header index has
// but the body index lacks (newest first, a few at a time, so Thunderbird stays
// responsive), and drops texts whose message is gone. Texts are keyed by the
// Message-ID header, so they survive Thunderbird restarts: only new mail has
// to be read again. Texts stored before attachments were recorded are read
// once more, after all unread messages.

import { createBodyIndex, tokenize } from "../core/body-index.js";
import { snippet } from "../core/snippet.js";
import { normalize } from "../core/normalize.js";
import { readMessage } from "./body-text.js";
import { createEmitter } from "./emitter.js";
import { sleep, withTimeout, mapLimit } from "./async.js";

const MAX_STORED_TEXT = 20_000;
/** Texts kept in memory for snippets, normalized: typing on shows mostly the same results. */
const SNIPPET_CACHE_SIZE = 200;
/** Reading one message may hang (e.g. IMAP); give up on it after this long. */
const MS_PER_SECOND = 1000;

export const READ_TIMEOUT_MS = 30_000;

/** A stored or freshly read text as the body index takes it. */
const indexEntry = ({ key, tokens, attachments }) => [key, tokens, attachments];

/**
 * @param headers the index service (background/service.js): its index and status.
 * @param readsText whether the text of a record's message may be read (the user
 *   can exclude folders); call refilter() when it changes.
 */
export const createBodyService = ({
  api,
  store,
  headers,
  index = createBodyIndex(),
  readsText = () => true,
  extract = (id) => readMessage(api, id),
  concurrency = 4,
  batchSize = 20,
  pauseMs = 25,
  readTimeoutMs = READ_TIMEOUT_MS,
  log = console.warn,
  info = console.info,
}) => {
  const changes = createEmitter();
  const failed = new Set();
  let state = "loading";
  let progress = { done: 0, total: 0 };
  let running = null;
  let again = false;
  // Whether texts may be orphaned that only a full look at the header index finds
  // (stored ones whose message was deleted while Thunderbird was closed).
  let fullCleanUp = true;

  // Message-ID -> {text, norm}, least recently used first.
  const snippetTexts = new Map();
  const forgetTexts = (keys) => keys.forEach((key) => snippetTexts.delete(key));
  const rememberText = (key, entry) => {
    snippetTexts.delete(key);
    snippetTexts.set(key, entry);
    if (snippetTexts.size > SNIPPET_CACHE_SIZE) snippetTexts.delete(snippetTexts.keys().next().value);
  };

  /** The texts of `keys` that are stored, as a Map of key to {text, norm}. */
  const textsOf = async (keys) => {
    const missing = keys.filter((key) => !snippetTexts.has(key));
    const loaded = missing.length ? await store.getBodyTexts(missing) : new Map();
    const texts = new Map();
    for (const key of keys) {
      const entry =
        snippetTexts.get(key) ?? (loaded.has(key) ? { text: loaded.get(key), norm: normalize(loaded.get(key)) } : null);
      if (!entry) continue;
      rememberText(key, entry);
      texts.set(key, entry);
    }
    return texts;
  };

  /** Drop texts from the index and the store. */
  const dropTexts = async (keys) => {
    index.removeAll(keys);
    forgetTexts(keys);
    await store.deleteBodies(keys);
  };

  const status = () => ({ state, ...progress });
  const notify = () => changes.emit(status());

  const keyOf = (record) => record.headerMessageId;

  // What the header index holds, kept up to date from its changes instead of
  // scanning it on every change: the records whose text may be read
  // (`wanted`), by id and by Message-ID, and the Message-IDs that may still need
  // reading (`pending`; checked again when read, so it may hold too many).
  const wanted = new Map();
  const idsByKey = new Map();
  const pending = new Set();
  // Message-IDs that lost their last wanted record: their texts may be gone.
  const orphans = new Set();

  const isWanted = (record) => Boolean(keyOf(record)) && !record.headersOnly && readsText(record);
  const needsRead = (key) => !index.has(key) || index.isStale(key);

  const unwant = (id) => {
    const record = wanted.get(id);
    if (!record) return;
    wanted.delete(id);
    const key = keyOf(record);
    const ids = idsByKey.get(key);
    ids.delete(id);
    if (ids.size === 0) {
      idsByKey.delete(key);
      orphans.add(key);
    }
  };

  const track = (record) => {
    unwant(record.id);
    if (!isWanted(record)) return;
    const key = keyOf(record);
    wanted.set(record.id, record);
    if (!idsByKey.has(key)) idsByKey.set(key, new Set());
    idsByKey.get(key).add(record.id);
    orphans.delete(key);
    if (needsRead(key)) pending.add(key);
  };

  const followHeaders = ({ upserted, removed }) => {
    upserted.forEach(track);
    removed.forEach(unwant);
  };

  /** Track every record of the header index from scratch: at start, and when `readsText` changes. */
  const trackAll = () => {
    for (const id of [...wanted.keys()]) unwant(id);
    orphans.clear();
    for (const { record } of headers.index.snapshot().entries) track(record);
  };

  /** Messages whose text is missing, then those stored without attachments; each newest first, one per Message-ID. */
  const missing = () => {
    const unread = [];
    const stale = [];
    for (const key of pending) {
      pending.delete(key);
      const ids = idsByKey.get(key);
      if (!ids || !needsRead(key)) continue;
      // Any of its messages will do, but not one that could not be read this session.
      const id = [...ids].find((candidate) => !failed.has(candidate));
      if (id === undefined) continue;
      (index.has(key) ? stale : unread).push(wanted.get(id));
    }
    const newestFirst = (a, b) => b.date - a.date;
    return [...unread.sort(newestFirst), ...stale.sort(newestFirst)];
  };

  const read = async (record) => {
    try {
      const { text: full, attachments } = await withTimeout(extract(record.id), readTimeoutMs);
      const text = full.slice(0, MAX_STORED_TEXT);
      return { key: keyOf(record), tokens: tokenize(text), text, attachments };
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
  const cleanUp = async () => {
    if (headers.status().state !== "ready") return;
    const candidates = fullCleanUp ? index.keys() : [...orphans];
    fullCleanUp = false;
    orphans.clear();
    const gone = candidates.filter((key) => !idsByKey.has(key) && index.has(key));
    if (gone.length) await dropTexts(gone);
  };

  const drain = async () => {
    const todo = missing();
    progress = { done: idsByKey.size - todo.length, total: idsByKey.size };
    if (todo.length) {
      state = "indexing";
      notify();
      info(`[good-search] reading the text of ${todo.length} messages (${progress.done} of ${progress.total} done)`);
    }
    const started = Date.now();
    for (let i = 0; i < todo.length; i += batchSize) {
      const bodies = (await mapLimit(todo.slice(i, i + batchSize), concurrency, read)).filter(Boolean);
      const fresh = bodies.filter((body) => !index.has(body.key) || index.isStale(body.key));
      if (fresh.length) {
        forgetTexts(fresh.map((body) => body.key));
        await store.putBodies(fresh);
        index.addAll(fresh.map(indexEntry));
      }
      progress = { ...progress, done: Math.min(progress.total, progress.done + Math.min(batchSize, todo.length - i)) };
      notify();
      if (pauseMs) await sleep(pauseMs);
    }
    if (todo.length) {
      info(
        `[good-search] read ${todo.length} texts in ${Math.round((Date.now() - started) / MS_PER_SECOND)} s; ${failed.size} unreadable this session`,
      );
    }
    await cleanUp();
  };

  /** Read what is missing; if called while reading, look again afterwards. */
  const kick = () => {
    if (state === "loading") return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await drain().catch((error) => log("[good-search] text indexing failed:", error));
      } while (again || pending.size > 0);
    })().finally(() => {
      running = null;
      state = "ready";
      notify();
    });
    return running;
  };

  return {
    index,
    status,
    subscribe: changes.subscribe,

    /**
     * Load the stored texts; resolves once they are loaded. Then read the missing
     * ones in the background, now and whenever the headers change (see idle()).
     * Loading goes batch by batch, yielding in between, so searches are answered meanwhile.
     */
    async start() {
      notify();
      try {
        for await (const batch of store.loadBodyTokens()) {
          index.addAll(batch.map(indexEntry));
          progress = { done: index.size(), total: 0 };
          notify();
          await sleep(0);
        }
      } catch (error) {
        log("[good-search] could not load message texts:", error);
      }
      state = "ready";
      trackAll();
      headers.index.subscribe(followHeaders);
      headers.subscribe(() => kick());
      kick();
    },

    /** Apply a change of `readsText`: forget the texts it now rejects, read the ones it now accepts. */
    async refilter() {
      const allowed = new Set();
      const denied = new Set();
      for (const { record } of headers.index.snapshot().entries) {
        const key = keyOf(record);
        if (key) (readsText(record) ? allowed : denied).add(key);
      }
      const drop = [...denied].filter((key) => !allowed.has(key) && index.has(key));
      if (drop.length) await dropTexts(drop);
      trackAll();
      fullCleanUp = true;
      kick();
    },

    /** Resolves when no text is being read. */
    async idle() {
      while (running) await running;
    },

    /** Snippets of the texts of `results` that matched there: Map of record id to snippet. */
    async snippets(results) {
      const wanted = results.filter((result) => result.bodyTerms.length && keyOf(result.record));
      if (wanted.length === 0) return new Map();
      const texts = await textsOf([...new Set(wanted.map((result) => keyOf(result.record)))]);
      const snippetOf = ({ record, bodyTerms }) => {
        const entry = texts.get(keyOf(record));
        return entry && snippet(entry.text, bodyTerms, undefined, entry.norm);
      };
      return new Map(wanted.map((result) => [result.record.id, snippetOf(result)]).filter(([, found]) => found));
    },
  };
};
