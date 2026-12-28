// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Word index over message text: for every word (normalized token), the
// documents containing it. A document is a message's text, keyed by its
// Message-ID header, which unlike Thunderbird's message ids stays the same
// across sessions. Query words match tokens by prefix, so typing
// `rad reg` finds "Radon Regard".
// It also knows which documents have attachments, for `has:attachment`:
// texts stored before that was recorded count as unknown until read again.

import { normalize } from "./normalize.js";

const TOKEN = /[\p{L}\p{N}]+/gu;
export const MIN_TOKEN_LENGTH = 2;
export const MAX_TOKEN_LENGTH = 40;
export const MAX_TOKENS_PER_DOCUMENT = 4000;
const MATCH_CACHE_SIZE = 64;
const PREFIX_CACHE_SIZE = 256;

/** The distinct normalized words of `text`, in order of first appearance. */
export const tokenize = (text) => {
  const seen = new Set();
  for (const [token] of normalize(text).matchAll(TOKEN)) {
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) continue;
    seen.add(token);
    if (seen.size >= MAX_TOKENS_PER_DOCUMENT) break;
  }
  return [...seen];
};

/** The words of an already normalized query value, in order, repeats kept. */
export const queryWords = (value) => [...value.matchAll(TOKEN)].map(([word]) => word);

export const createBodyIndex = () => {
  const tokenIds = new Map();
  const tokens = [];
  const postings = [];
  const keys = [];
  const docs = new Map();
  const attached = [];
  let removed = 0;
  let version = 0;
  let matchCache = new Map();
  let prefixCache = new Map();
  let prefixVocabulary = 0;

  const changed = () => {
    version++;
    matchCache = new Map();
  };

  const forget = (key) => {
    const doc = docs.get(key);
    if (doc === undefined) return false;
    keys[doc] = null;
    attached[doc] = undefined;
    docs.delete(key);
    removed++;
    return true;
  };

  /** Drop removed documents from the postings once they make up most of them. */
  const compact = () => {
    if (removed < 10_000 || removed < docs.size) return;
    for (let id = 0; id < postings.length; id++) postings[id] = postings[id].filter((doc) => keys[doc] !== null);
    removed = 0;
  };

  const tokensWithPrefix = (prefix) => {
    if (prefixVocabulary !== tokens.length || prefixCache.size >= PREFIX_CACHE_SIZE) {
      prefixCache = new Map();
      prefixVocabulary = tokens.length;
    }
    let ids = prefixCache.get(prefix);
    if (ids) return ids;
    // Narrow the list of a cached shorter prefix instead of the whole vocabulary.
    let base = null;
    for (let length = prefix.length - 1; length > 0 && !base; length--) base = prefixCache.get(prefix.slice(0, length));
    ids = [];
    if (base) {
      for (const id of base) if (tokens[id].startsWith(prefix)) ids.push(id);
    } else {
      for (let id = 0; id < tokens.length; id++) if (tokens[id].startsWith(prefix)) ids.push(id);
    }
    prefixCache.set(prefix, ids);
    return ids;
  };

  const markAll = (ids, size) => {
    const set = new Uint8Array(size);
    for (const id of ids) for (const doc of postings[id]) set[doc] = 1;
    return set;
  };

  return {
    version: () => version,
    size: () => docs.size,
    has: (key) => docs.has(key),
    keys: () => [...docs.keys()],
    /** Document number of `key`, or -1. Valid until the index changes. */
    docOf: (key) => docs.get(key) ?? -1,

    /** Whether document number `doc` has attachments: true, false, or undefined if unknown. */
    hasAttachments: (doc) => attached[doc],
    /** Whether `key` was stored before attachments were recorded, so it should be read again. */
    isStale: (key) => docs.has(key) && attached[docs.get(key)] === undefined,

    /**
     * Add or replace documents: `[key, tokens, attachments?][]`, tokens as from
     * tokenize(), attachments the file names (missing: unknown).
     */
    addAll(entries) {
      if (entries.length === 0) return;
      for (const [key, words, attachments] of entries) {
        forget(key);
        const doc = keys.length;
        keys.push(key);
        attached[doc] = attachments ? attachments.length > 0 : undefined;
        docs.set(key, doc);
        for (const word of words) {
          let id = tokenIds.get(word);
          if (id === undefined) {
            id = tokens.length;
            tokens.push(word);
            tokenIds.set(word, id);
            postings.push([]);
          }
          postings[id].push(doc);
        }
      }
      changed();
    },

    removeAll(list) {
      let any = false;
      for (const key of list) any = forget(key) || any;
      if (!any) return;
      compact();
      changed();
    },

    /**
     * The documents matching a query term: a set indexed by document number, or
     * null if none can. Every word of the term must occur as a token prefix; in an
     * exact (quoted) term, all words but the last must occur whole. Word order is
     * not checked.
     */
    match({ value, exact = false }) {
      const cacheKey = `${exact ? '"' : ""}${value}`;
      if (matchCache.has(cacheKey)) return matchCache.get(cacheKey);
      const words = queryWords(value);
      let set = null;
      for (let i = 0; i < words.length; i++) {
        const whole = exact && i < words.length - 1;
        const id = whole ? tokenIds.get(words[i]) : undefined;
        const ids = whole ? (id === undefined ? [] : [id]) : tokensWithPrefix(words[i]);
        if (ids.length === 0) {
          set = null;
          break;
        }
        const next = markAll(ids, keys.length);
        if (set) for (let doc = 0; doc < set.length; doc++) set[doc] &= next[doc];
        else set = next;
      }
      if (matchCache.size >= MATCH_CACHE_SIZE) matchCache = new Map();
      matchCache.set(cacheKey, set);
      return set;
    },
  };
};
