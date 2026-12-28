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

  /** Drop the token lookup cache when the vocabulary grew or the cache is full. */
  const checkPrefixCache = () => {
    if (prefixVocabulary !== tokens.length || prefixCache.size >= PREFIX_CACHE_SIZE) {
      prefixCache = new Map();
      prefixVocabulary = tokens.length;
    }
  };

  const tokensWithPrefix = (prefix) => {
    checkPrefixCache();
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

  /**
   * Tokens matching a wildcard word, cached like prefixes. Without an end anchor,
   * a shorter word (as typed) matches a superset, so while the user types on,
   * only the tokens of the shorter one are tested, not the whole vocabulary.
   */
  const tokensMatching = (wild, whole) => {
    checkPrefixCache();
    const ended = whole && !wild.open;
    const keyOf = (source) => `\u0001${ended ? 1 : 0}${source}`;
    let ids = prefixCache.get(keyOf(wild.source));
    if (ids) return ids;
    let base = null;
    for (let length = wild.source.length - 1; !ended && length > 1 && !base; length--) {
      base = prefixCache.get(keyOf(wild.source.slice(0, length)));
    }
    const test = wildcardTester(wild, whole);
    ids = [];
    if (base) {
      for (const id of base) if (test(tokens[id])) ids.push(id);
    } else {
      for (let id = 0; id < tokens.length; id++) if (test(tokens[id])) ids.push(id);
    }
    prefixCache.set(keyOf(wild.source), ids);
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
     * null if none can. Every word of the term must occur as a token prefix (or
     * match a token, for words with `*`); in an exact (quoted) term, all words but
     * the last must occur whole. Word order is not checked.
     */
    match({ value, exact = false }) {
      const cacheKey = `${exact ? '"' : ""}${value}`;
      if (matchCache.has(cacheKey)) return matchCache.get(cacheKey);
      const words = bodyWords(value);
      let set = null;
      for (let i = 0; i < words.length; i++) {
        const whole = exact && i < words.length - 1;
        const { word } = words[i];
        const id = whole && word !== undefined ? tokenIds.get(word) : undefined;
        const ids =
          word === undefined
            ? tokensMatching(words[i], whole)
            : whole
              ? id === undefined
                ? []
                : [id]
              : tokensWithPrefix(word);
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
