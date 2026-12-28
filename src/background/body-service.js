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

const MAX_STORED_TEXT = 20_000;
/** Texts kept in memory for snippets, normalized: typing on shows mostly the same results. */
const SNIPPET_CACHE_SIZE = 200;
/** Reading one message may hang (e.g. IMAP); give up on it after this long. */
export const READ_TIMEOUT_MS = 30_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/** Run `fn` over `items`, at most `limit` at a time. */
const mapLimit = async (items, limit, fn) => {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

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
  let cleanedFor = null;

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

  /** Messages whose text is missing, then those stored without attachments; each newest first, one per Message-ID. */
  const missing = () => {
    const seen = new Set();
    const keys = new Set();
    const unread = [];
    const stale = [];
    for (const { record } of headers.index.snapshot().entries) {
      const key = keyOf(record);
      if (!key || !readsText(record) || record.headersOnly) continue;
      keys.add(key);
      if (failed.has(record.id) || seen.has(key)) continue;
      const list = !index.has(key) ? unread : index.isStale(key) ? stale : null;
      if (!list) continue;
      seen.add(key);
      list.push(record);
    }
    const newestFirst = (a, b) => b.date - a.date;
    return { todo: [...unread.sort(newestFirst), ...stale.sort(newestFirst)], keys };
  };

  const read = async (record) => {
    try {
      const { text: full, attachments } = await withTimeout(extract(record.id), readTimeoutMs);
      const text = full.slice(0, MAX_STORED_TEXT);
      return { key: keyOf(record), tokens: tokenize(text), text, attachments };
    } catch (error) {
      failed.add(record.id);
      log(`[good-search] could not read the text of message ${record.id}:`, error);
      return null;
    }
  };

  /** Once the header index is complete, forget the texts of messages that are gone. */
  const cleanUp = async (keys) => {
    const version = headers.index.snapshot().version;
    if (headers.status().state !== "ready" || cleanedFor === version) return;
    cleanedFor = version;
    const gone = index.keys().filter((key) => !keys.has(key));
    if (gone.length) await dropTexts(gone);
  };

  const drain = async () => {
    const { todo, keys } = missing();
    progress = { done: keys.size - todo.length, total: keys.size };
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
        index.addAll(fresh.map(({ key, tokens, attachments }) => [key, tokens, attachments]));
      }
      progress = { ...progress, done: Math.min(progress.total, progress.done + Math.min(batchSize, todo.length - i)) };
      notify();
      if (pauseMs) await sleep(pauseMs);
    }
    if (todo.length) {
      info(
        `[good-search] read ${todo.length} texts in ${Math.round((Date.now() - started) / 1000)} s; ${failed.size} unreadable this session`,
      );
    }
    await cleanUp(keys);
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
      } while (again);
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
          index.addAll(batch.map(({ key, tokens, attachments }) => [key, tokens, attachments]));
          progress = { done: index.size(), total: 0 };
          notify();
          await sleep(0);
        }
      } catch (error) {
        log("[good-search] could not load message texts:", error);
      }
      state = "ready";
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
      cleanedFor = null;
      kick();
    },

    /** Resolves when no text is being read. */
    async idle() {
      while (running) await running;
    },

    /** Snippets of the texts of `results` that matched there: Map of record id to snippet. */
    async snippets(results) {
      const wanted = results.filter((r) => r.bodyTerms.length && keyOf(r.record));
      if (wanted.length === 0) return new Map();
      const texts = await textsOf([...new Set(wanted.map((r) => keyOf(r.record)))]);
      const snippets = new Map();
      for (const { record, bodyTerms } of wanted) {
        const entry = texts.get(keyOf(record));
        const s = entry && snippet(entry.text, bodyTerms, undefined, entry.norm);
        if (s) snippets.set(record.id, s);
      }
      return snippets;
    },
  };
};
