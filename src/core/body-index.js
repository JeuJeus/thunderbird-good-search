// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Word index over message text: for every word (normalized token), the
// documents containing it. A document is a message's text, keyed by its
// Message-ID header, which unlike Thunderbird's message ids stays the same
// across sessions. Query words match tokens by prefix, so typing
// `rad reg` finds "Radon Regard"; words with `*` match by pattern, so `*gard`
// finds it too (see bodyWords).
// It also knows which documents have attachments, for `has:attachment`:
// texts stored before that was recorded count as unknown until read again.

import { normalize } from "./normalize.js";

/** A word of message text: a run of letters and digits. */
export const WORD = /[\p{L}\p{N}]+/gu;
export const MIN_TOKEN_LENGTH = 2;
export const MAX_TOKEN_LENGTH = 40;
export const MAX_TOKENS_PER_DOCUMENT = 4000;
const MATCH_CACHE_SIZE = 64;
/** The highest count a Uint8Array holds: past it, intersect() counts in a Uint16Array. */
const MAX_UINT8 = 0xff;
const TOKEN_CACHE_SIZE = 256;

/** The distinct normalized words of `text`, in order of first appearance. */
export const tokenize = (text) => {
  const seen = new Set();
  for (const [token] of normalize(text).matchAll(WORD)) {
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) continue;
    seen.add(token);
    if (seen.size >= MAX_TOKENS_PER_DOCUMENT) break;
  }
  return [...seen];
};

/** The words of an already normalized query value, in order, repeats kept. */
export const queryWords = (value) => [...value.matchAll(WORD)].map(([word]) => word);

/** Wildcard words with fewer literal characters than this match too much: they are left out. */
const MIN_WILDCARD_LITERAL = 2;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * How the words of a normalized query value match message text, whose tokens
 * are runs of letters and digits:
 *   {word}                    a plain word: a token starting with it ("inv*" is one too)
 *   {segments, anchored, open}  a word with `*` inside or in front: a token with the
 *                             segments in order, from its start if `anchored` ("*gard" is not),
 *                             and open-ended after the last if `open` ("*gard*" is);
 *                             `source` is the word as typed
 * A `*` stays inside one token: other characters split the value into words.
 */
export const bodyWords = (value) =>
  value
    .split(/[^\p{L}\p{N}*]+/u)
    .filter(Boolean)
    .flatMap((piece) => {
      const segments = piece.split("*").filter(Boolean);
      const anchored = !piece.startsWith("*");
      if (segments.length === 0) return [];
      if (anchored && segments.length === 1) return [{ word: segments[0] }];
      if (segments.join("").length < MIN_WILDCARD_LITERAL) return [];
      return [{ segments, anchored, open: piece.endsWith("*"), source: piece }];
    });

/** A test of a token against a wildcard word; `whole` also requires it to end there, unless it is open. */
export const wildcardTester = ({ segments, anchored, open }, whole = false) => {
  const end = whole && !open ? "$" : "";
  // The common case, one piece like "*gard": plain string checks, much faster than a regex.
  if (segments.length === 1 && !anchored) {
    const [piece] = segments;
    return end ? (token) => token.endsWith(piece) : (token) => token.includes(piece);
  }
  const pattern = new RegExp(`${anchored ? "^" : ""}${segments.map(escapeRegExp).join(".*")}${end}`);
  return (token) => pattern.test(token);
};

/** Compact once at least this many documents are removed (and they are at least half of all). */
export const COMPACT_AFTER = 10_000;

/** `compactAfter`: see COMPACT_AFTER; tests set it lower. */
export const createBodyIndex = ({ compactAfter = COMPACT_AFTER } = {}) => {
  const tokenIds = new Map();
  const tokens = [];
  const postings = [];
  const keys = [];
  const docs = new Map();
  const attached = [];
  let removed = 0;
  let version = 0;
  let matchCache = new Map();
  // Token ids per prefix or wildcard word: {ids, test, upTo}, `upTo` the vocabulary size covered.
  let tokenCache = new Map();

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

  /**
   * Once removed documents (deleted, or replaced by a newer read of their text)
   * make up half of all, renumber the rest from 0 and drop the removed ones from
   * the postings, and the words no document has left from the vocabulary.
   * Otherwise their slots would grow every per-query array for the whole session.
   */
  const compact = () => {
    if (removed < compactAfter || removed < docs.size) return;
    const renumbered = new Int32Array(keys.length).fill(-1);
    let next = 0;
    for (let doc = 0; doc < keys.length; doc++) {
      if (keys[doc] === null) continue;
      renumbered[doc] = next;
      keys[next] = keys[doc];
      attached[next] = attached[doc];
      docs.set(keys[next], next);
      next++;
    }
    keys.length = next;
    attached.length = next;

    const oldTokens = tokens.splice(0);
    const oldPostings = postings.splice(0);
    tokenIds.clear();
    for (let id = 0; id < oldTokens.length; id++) {
      const list = [];
      for (const doc of oldPostings[id]) if (renumbered[doc] >= 0) list.push(renumbered[doc]);
      if (list.length === 0) continue;
      tokenIds.set(oldTokens[id], tokens.length);
      tokens.push(oldTokens[id]);
      postings.push(list);
    }
    // Cached token ids point into the old vocabulary.
    tokenCache = new Map();
    removed = 0;
  };

  /** The cached token ids for `key`, brought up to date with the tokens added since; or null. */
  const cachedIds = (key) => {
    const entry = tokenCache.get(key);
    if (!entry) return null;
    for (let id = entry.upTo; id < tokens.length; id++) if (entry.test(tokens[id])) entry.ids.push(id);
    entry.upTo = tokens.length;
    return entry.ids;
  };

  /**
   * The ids of the tokens passing `test`, cached under `key`. `wider` lists keys
   * whose tokens are a superset (shorter prefixes), longest first: the first
   * one cached is narrowed down instead of scanning the whole vocabulary, so
   * each keystroke only tests the tokens of the one before.
   */
  const tokensPassing = (key, test, wider) => {
    const hit = cachedIds(key);
    if (hit) return hit;
    let base = null;
    for (const widerKey of wider) if ((base = cachedIds(widerKey))) break;
    const ids = [];
    if (base) {
      for (const id of base) if (test(tokens[id])) ids.push(id);
    } else {
      for (let id = 0; id < tokens.length; id++) if (test(tokens[id])) ids.push(id);
    }
    if (tokenCache.size >= TOKEN_CACHE_SIZE) tokenCache = new Map();
    tokenCache.set(key, { ids, test, upTo: tokens.length });
    return ids;
  };

  /** `text.slice(0, n)` for n from `text.length - 1` down to `min`. */
  const shorter = function* (text, min, keyOf = (piece) => piece) {
    for (let length = text.length - 1; length >= min; length--) yield keyOf(text.slice(0, length));
  };

  const tokensWithPrefix = (prefix) => tokensPassing(prefix, (token) => token.startsWith(prefix), shorter(prefix, 1));

  /**
   * Tokens matching a wildcard word. Without an end anchor, a shorter word (as
   * typed) matches a superset, so while the user types on, only the tokens of
   * the shorter one are tested.
   */
  const tokensMatching = (wild, whole) => {
    const ended = whole && !wild.open;
    const keyOf = (source) => `\u0001${ended ? 1 : 0}${source}`;
    return tokensPassing(keyOf(wild.source), wildcardTester(wild, whole), ended ? [] : shorter(wild.source, 2, keyOf));
  };

  /**
   * The documents containing a token of every list in `lists`, as a set indexed
   * by document number (1 = in it). One counter per document: list i moves it
   * from i to i + 1, so it reaches the end only if every list has it.
   */
  const intersect = (lists) => {
    const set = lists.length <= MAX_UINT8 ? new Uint8Array(keys.length) : new Uint16Array(keys.length);
    /** Move the documents in `docs` that every list before `list` has on to `list + 1`. */
    const count = (docs, list) => {
      for (let k = 0; k < docs.length; k++) if (set[docs[k]] === list) set[docs[k]] = list + 1;
    };
    for (let i = 0; i < lists.length; i++) for (const id of lists[i]) count(postings[id], i);
    if (lists.length !== 1) for (let doc = 0; doc < set.length; doc++) set[doc] = set[doc] === lists.length ? 1 : 0;
    return set;
  };

  /** The ids of the tokens a query word matches: as a prefix, or `whole`, or by its wildcard pattern. */
  const tokensOf = (queryWord, whole) => {
    const { word } = queryWord;
    if (word === undefined) return tokensMatching(queryWord, whole);
    if (!whole) return tokensWithPrefix(word);
    return tokenIds.has(word) ? [tokenIds.get(word)] : [];
  };

  /** Per query word, the ids of the tokens it matches; none at all if one word matches nothing. */
  const tokenListsOf = (words, exact) => {
    const lists = [];
    for (let i = 0; i < words.length; i++) {
      // In an exact (quoted) term, all words but the last must occur whole.
      const ids = tokensOf(words[i], exact && i < words.length - 1);
      if (ids.length === 0) return [];
      lists.push(ids);
    }
    return lists;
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
      compact();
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
     * null if none can. Every word of the term must occur as a token prefix (or
     * match a token, for words with `*`); in an exact (quoted) term, all words but
     * the last must occur whole. Word order is not checked.
     */
    match({ value, exact = false }) {
      const cacheKey = `${exact ? '"' : ""}${value}`;
      if (matchCache.has(cacheKey)) return matchCache.get(cacheKey);
      const lists = tokenListsOf(bodyWords(value), exact);
      const set = lists.length ? intersect(lists) : null;
      if (matchCache.size >= MATCH_CACHE_SIZE) matchCache = new Map();
      matchCache.set(cacheKey, set);
      return set;
    },
  };
};
