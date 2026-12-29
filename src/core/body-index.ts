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
//
// It holds the words of every message (millions of postings) and changes as
// texts are read, so it is built from arrays changed in place, not copied (see
// eslint.config.ts). Its interface hands out nothing that can change it.

import { normalize } from "./normalize.ts";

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
export const tokenize = (text: string): readonly string[] => {
  const seen = new Set<string>();
  for (const [token] of normalize(text).matchAll(WORD)) {
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) continue;
    seen.add(token);
    if (seen.size >= MAX_TOKENS_PER_DOCUMENT) break;
  }
  return [...seen];
};

/** The words of an already normalized query value, in order, repeats kept. */
export const queryWords = (value: string): readonly string[] => [...value.matchAll(WORD)].map(([word]) => word);

/** A plain query word: matches a token starting with it ("inv*" is one too). */
export interface PlainWord {
  readonly word: string;
}

/**
 * A query word with `*` inside or in front: matches a token with the segments
 * in order, from its start if `anchored` ("*gard" is not), and open-ended after
 * the last if `open` ("*gard*" is). `source` is the word as typed.
 */
export interface WildWord {
  readonly segments: readonly string[];
  readonly anchored: boolean;
  readonly open: boolean;
  readonly source: string;
}

export type QueryWord = PlainWord | WildWord;

/** Wildcard words with fewer literal characters than this match too much: they are left out. */
const MIN_WILDCARD_LITERAL = 2;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The query word a piece of a query value (no separators in it) stands for; none if it matches too much. */
const wordOf = (piece: string): readonly QueryWord[] => {
  const segments = piece.split("*").filter(Boolean);
  const anchored = !piece.startsWith("*");
  const [first] = segments;
  if (first === undefined) return [];
  if (anchored && segments.length === 1) return [{ word: first }];
  if (segments.join("").length < MIN_WILDCARD_LITERAL) return [];
  return [{ segments, anchored, open: piece.endsWith("*"), source: piece }];
};

/**
 * How the words of a normalized query value match message text, whose tokens
 * are runs of letters and digits. A `*` stays inside one token: other
 * characters split the value into words.
 */
export const bodyWords = (value: string): readonly QueryWord[] =>
  value
    .split(/[^\p{L}\p{N}*]+/u)
    .filter(Boolean)
    .flatMap(wordOf);

/** A test of a token against a wildcard word; `whole` also requires it to end there, unless it is open. */
export const wildcardTester = ({ segments, anchored, open }: WildWord, whole = false): ((token: string) => boolean) => {
  const end = whole && !open ? "$" : "";
  const [piece] = segments;
  // The common case, one piece like "*gard": plain string checks, much faster than a regex.
  if (piece !== undefined && segments.length === 1 && !anchored) {
    return end ? (token) => token.endsWith(piece) : (token) => token.includes(piece);
  }
  const pattern = new RegExp(`${anchored ? "^" : ""}${segments.map(escapeRegExp).join(".*")}${end}`);
  return (token) => pattern.test(token);
};

/** Compact once at least this many documents are removed (and they are at least half of all). */
export const COMPACT_AFTER = 10_000;

/** The documents matching a term: indexed by document number, 1 for a match. */
export type DocumentSet = Readonly<Uint8Array | Uint16Array>;

/** A document to add: its key, its tokens (from tokenize()), the names of its attachments (missing: unknown). */
export type IndexEntry = readonly [key: string, tokens: readonly string[], attachments?: readonly string[]];

export interface BodyIndex {
  /** Changes whenever the documents change; cached matches are only valid for one version. */
  readonly version: () => number;
  readonly size: () => number;
  readonly has: (key: string) => boolean;
  readonly keys: () => readonly string[];
  /** Document number of `key`, or -1. Valid until the index changes. */
  readonly docOf: (key: string) => number;
  /** Whether document number `doc` has attachments: true, false, or undefined if unknown. */
  readonly hasAttachments: (doc: number) => boolean | undefined;
  /** Whether `key` was stored before attachments were recorded, so it should be read again. */
  readonly isStale: (key: string) => boolean;
  /** Add or replace documents. */
  readonly addAll: (entries: readonly IndexEntry[]) => void;
  readonly removeAll: (keys: readonly string[]) => void;
  /**
   * The documents matching a query term, or null if none can. Every word of the
   * term must occur as a token prefix (or match a token, for words with `*`); in
   * an exact (quoted) term, all words but the last must occur whole. Word order
   * is not checked.
   */
  readonly match: (term: { readonly value: string; readonly exact?: boolean }) => DocumentSet | null;
}

interface TokenCacheEntry {
  readonly ids: number[];
  readonly test: (token: string) => boolean;
  /** How many tokens of the vocabulary `ids` covers. */
  upTo: number;
}

/** `compactAfter`: see COMPACT_AFTER; tests set it lower. */
export const createBodyIndex = ({
  compactAfter = COMPACT_AFTER,
}: { readonly compactAfter?: number } = {}): BodyIndex => {
  const tokenIds = new Map<string, number>();
  const tokens: string[] = [];
  const postings: number[][] = [];
  const keys: (string | null)[] = [];
  const docs = new Map<string, number>();
  const attached: (boolean | undefined)[] = [];
  let removed = 0;
  let version = 0;
  let matchCache = new Map<string, DocumentSet | null>();
  // Token ids per prefix or wildcard word.
  let tokenCache = new Map<string, TokenCacheEntry>();

  const changed = (): void => {
    version++;
    matchCache = new Map();
  };

  const forget = (key: string): boolean => {
    const doc = docs.get(key);
    if (doc === undefined) return false;
    keys[doc] = null;
    attached[doc] = undefined;
    docs.delete(key);
    removed++;
    return true;
  };

  /** Renumber the documents left from 0; returns the new number per old one, -1 for removed ones. */
  const renumberDocuments = (): Int32Array => {
    const renumbered = new Int32Array(keys.length).fill(-1);
    let next = 0;
    for (const [doc, key] of keys.entries()) {
      if (key === null) continue;
      renumbered[doc] = next;
      keys[next] = key;
      attached[next] = attached[doc];
      docs.set(key, next);
      next++;
    }
    keys.length = next;
    attached.length = next;
    return renumbered;
  };

  /** Rebuild the vocabulary and postings with the new document numbers, dropping words no document has left. */
  const renumberPostings = (renumbered: Int32Array): void => {
    const oldTokens = tokens.splice(0);
    const oldPostings = postings.splice(0);
    tokenIds.clear();
    for (const [id, token] of oldTokens.entries()) {
      const list = (oldPostings[id] ?? []).map((doc) => renumbered[doc] ?? -1).filter((doc) => doc >= 0);
      if (list.length === 0) continue;
      tokenIds.set(token, tokens.length);
      tokens.push(token);
      postings.push(list);
    }
  };

  /**
   * Once removed documents (deleted, or replaced by a newer read of their text)
   * make up half of all, renumber the rest from 0 and drop the removed ones from
   * the postings, and the words no document has left from the vocabulary.
   * Otherwise their slots would grow every per-query array for the whole session.
   */
  const compact = (): void => {
    if (removed < compactAfter || removed < docs.size) return;
    renumberPostings(renumberDocuments());
    // Cached token ids point into the old vocabulary.
    tokenCache = new Map();
    removed = 0;
  };

  /** The cached token ids for `key`, brought up to date with the tokens added since; or null. */
  const cachedIds = (key: string): readonly number[] | null => {
    const entry = tokenCache.get(key);
    if (!entry) return null;
    for (let id = entry.upTo; id < tokens.length; id++) if (entry.test(tokens[id] ?? "")) entry.ids.push(id);
    entry.upTo = tokens.length;
    return entry.ids;
  };

  /** The first of `wider` that is cached, or null. */
  const firstCached = (wider: Iterable<string>): readonly number[] | null => {
    for (const widerKey of wider) {
      const ids = cachedIds(widerKey);
      if (ids) return ids;
    }
    return null;
  };

  /**
   * The ids of the tokens passing `test`, cached under `key`. `wider` lists keys
   * whose tokens are a superset (shorter prefixes), longest first: the first
   * one cached is narrowed down instead of scanning the whole vocabulary, so
   * each keystroke only tests the tokens of the one before.
   */
  const tokensPassing = (key: string, test: (token: string) => boolean, wider: Iterable<string>): readonly number[] => {
    const hit = cachedIds(key);
    if (hit) return hit;
    const base = firstCached(wider);
    const ids: number[] = [];
    if (base) {
      for (const id of base) if (test(tokens[id] ?? "")) ids.push(id);
    } else {
      for (const [id, token] of tokens.entries()) if (test(token)) ids.push(id);
    }
    if (tokenCache.size >= TOKEN_CACHE_SIZE) tokenCache = new Map();
    tokenCache.set(key, { ids, test, upTo: tokens.length });
    return ids;
  };

  /** `text.slice(0, n)` for n from `text.length - 1` down to `min`. */
  const shorter = function* (
    text: string,
    min: number,
    keyOf: (piece: string) => string = (piece) => piece,
  ): Generator<string> {
    for (let length = text.length - 1; length >= min; length--) yield keyOf(text.slice(0, length));
  };

  const tokensWithPrefix = (prefix: string): readonly number[] =>
    tokensPassing(prefix, (token) => token.startsWith(prefix), shorter(prefix, 1));

  /**
   * Tokens matching a wildcard word. Without an end anchor, a shorter word (as
   * typed) matches a superset, so while the user types on, only the tokens of
   * the shorter one are tested.
   */
  const tokensMatching = (wild: WildWord, whole: boolean): readonly number[] => {
    const ended = whole && !wild.open;
    const keyOf = (source: string): string => `\u0001${ended ? 1 : 0}${source}`;
    return tokensPassing(keyOf(wild.source), wildcardTester(wild, whole), ended ? [] : shorter(wild.source, 2, keyOf));
  };

  /**
   * The documents containing a token of every list in `lists`, as a set indexed
   * by document number (1 = in it). One counter per document: list i moves it
   * from i to i + 1, so it reaches the end only if every list has it.
   */
  const intersect = (lists: readonly (readonly number[])[]): DocumentSet => {
    const set = lists.length <= MAX_UINT8 ? new Uint8Array(keys.length) : new Uint16Array(keys.length);
    /** Move the documents in `docs` that every list before `list` has on to `list + 1`. */
    const count = (docs: readonly number[], list: number): void => {
      for (const doc of docs) if (set[doc] === list) set[doc] = list + 1;
    };
    for (const [i, ids] of lists.entries()) for (const id of ids) count(postings[id] ?? [], i);
    if (lists.length !== 1) for (let doc = 0; doc < set.length; doc++) set[doc] = set[doc] === lists.length ? 1 : 0;
    return set;
  };

  /** The ids of the tokens a query word matches: as a prefix, or `whole`, or by its wildcard pattern. */
  const tokensOf = (queryWord: QueryWord, whole: boolean): readonly number[] => {
    if (!("word" in queryWord)) return tokensMatching(queryWord, whole);
    if (!whole) return tokensWithPrefix(queryWord.word);
    const id = tokenIds.get(queryWord.word);
    return id === undefined ? [] : [id];
  };

  /** Per query word, the ids of the tokens it matches; none at all if one word matches nothing. */
  const tokenListsOf = (words: readonly QueryWord[], exact: boolean): readonly (readonly number[])[] => {
    const lists: (readonly number[])[] = [];
    for (const [i, word] of words.entries()) {
      // In an exact (quoted) term, all words but the last must occur whole.
      const ids = tokensOf(word, exact && i < words.length - 1);
      if (ids.length === 0) return [];
      lists.push(ids);
    }
    return lists;
  };

  /** Add one document: number it, and add it to the postings of each of its tokens. */
  const addDocument = ([key, words, attachments]: IndexEntry): void => {
    forget(key);
    const doc = keys.length;
    keys.push(key);
    attached[doc] = attachments ? attachments.length > 0 : undefined;
    docs.set(key, doc);
    for (const word of words) {
      const known = tokenIds.get(word);
      if (known !== undefined) {
        postings[known]?.push(doc);
        continue;
      }
      tokenIds.set(word, tokens.length);
      tokens.push(word);
      postings.push([doc]);
    }
  };

  return {
    version: () => version,
    size: () => docs.size,
    has: (key) => docs.has(key),
    keys: () => [...docs.keys()],
    docOf: (key) => docs.get(key) ?? -1,
    hasAttachments: (doc) => attached[doc],
    isStale: (key) => {
      const doc = docs.get(key);
      return doc !== undefined && attached[doc] === undefined;
    },

    addAll(entries) {
      if (entries.length === 0) return;
      entries.forEach(addDocument);
      compact();
      changed();
    },

    removeAll(list) {
      const forgotten = list.map(forget);
      if (!forgotten.includes(true)) return;
      compact();
      changed();
    },

    match({ value, exact = false }) {
      const cacheKey = `${exact ? '"' : ""}${value}`;
      const cached = matchCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const lists = tokenListsOf(bodyWords(value), exact);
      const set = lists.length ? intersect(lists) : null;
      if (matchCache.size >= MATCH_CACHE_SIZE) matchCache = new Map();
      matchCache.set(cacheKey, set);
      return set;
    },
  };
};
