// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the body index (core/body-index.js) complete: loads the stored words
// of every message text, reads the text of the messages the header index has
// but the body index lacks (newest first, a few at a time, so Thunderbird stays
// responsive), and drops texts whose message is gone. Texts are keyed by the
// Message-ID header, so they survive Thunderbird restarts: only new mail has
// to be read again.

import { createBodyIndex, tokenize } from "../core/body-index.js";
import { snippet } from "../core/snippet.js";
import { extractText } from "./body-text.js";

const MAX_STORED_TEXT = 20_000;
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
  extract = (id) => extractText(api, id),
  concurrency = 4,
  batchSize = 20,
  pauseMs = 25,
  readTimeoutMs = READ_TIMEOUT_MS,
  log = console.warn,
  info = console.info,
}) => {
  const listeners = new Set();
  const failed = new Set();
  let state = "loading";
  let progress = { done: 0, total: 0 };
  let running = null;
  let again = false;
  let cleanedFor = null;

  const status = () => ({ state, ...progress });
  const notify = () => listeners.forEach((fn) => fn(status()));

  const keyOf = (record) => record.headerMessageId;

  /** Messages whose text is missing, newest first, one per Message-ID. */
  const missing = () => {
    const seen = new Set();
    const keys = new Set();
    const todo = [];
    for (const { record } of headers.index.snapshot().entries) {
      const key = keyOf(record);
      if (!key || !readsText(record)) continue;
      keys.add(key);
      if (index.has(key) || failed.has(record.id) || seen.has(key)) continue;
      seen.add(key);
      todo.push(record);
    }
    todo.sort((a, b) => b.date - a.date);
    return { todo, keys };
  };

  const read = async (record) => {
    try {
      const text = (await withTimeout(extract(record.id), readTimeoutMs)).slice(0, MAX_STORED_TEXT);
      return { key: keyOf(record), tokens: tokenize(text), text };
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
    if (gone.length === 0) return;
    index.removeAll(gone);
    await store.deleteBodies(gone);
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
      const fresh = bodies.filter((body) => !index.has(body.key));
      if (fresh.length) {
        await store.putBodies(fresh);
        index.addAll(fresh.map(({ key, tokens }) => [key, tokens]));
      }
      progress = { ...progress, done: Math.min(progress.total, progress.done + Math.min(batchSize, todo.length - i)) };
      notify();
      if (pauseMs) await sleep(pauseMs);
    }
    if (todo.length) {
      info(`[good-search] read ${todo.length} texts in ${Math.round((Date.now() - started) / 1000)} s; ${failed.size} unreadable this session`);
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
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /**
     * Load the stored texts; resolves once they are loaded. Then read the missing
     * ones in the background, now and whenever the headers change (see idle()).
     * Loading goes batch by batch, yielding in between, so searches are answered meanwhile.
     */
    async start() {
      notify();
      try {
        for await (const batch of store.loadBodyTokens()) {
          index.addAll(batch.map(({ key, tokens }) => [key, tokens]));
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
      if (drop.length) {
        index.removeAll(drop);
        await store.deleteBodies(drop);
      }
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
      const texts = await store.getBodyTexts([...new Set(wanted.map((r) => keyOf(r.record)))]);
      const snippets = new Map();
      for (const { record, bodyTerms } of wanted) {
        const s = snippet(texts.get(keyOf(record)), bodyTerms);
        if (s) snippets.set(record.id, s);
      }
      return snippets;
    },
  };
};
