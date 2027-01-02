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
// Texts stored by an older way of reading may be marked stale: they are read
// again, but found meanwhile (see isStale).
// The words of attachment names count as words of the text, so `contract.pdf`
// finds the message it is attached to.
//
// It holds the words of every message (millions of postings) and changes as
// texts are read, so it is built from arrays changed in place, not copied (see
// eslint.config.ts). Its interface hands out nothing that can change it.
//
// Postings, the documents of each word, are kept in two parts. The packed part
// is two typed arrays: every word's documents one after the other, and where
// each word's run starts. That takes 4 bytes per posting instead of the 8 of a
// plain array. The tail holds, per word, the documents added since, in plain
// arrays; it is packed in once it grows large, and by pack().

import { fold } from "./normalize.ts";

/** A word of message text: a run of letters and digits. */
export const WORD = /[\p{L}\p{N}]+/gu;
export const MIN_TOKEN_LENGTH = 2;
export const MAX_TOKEN_LENGTH = 40;
export const MAX_TOKENS_PER_DOCUMENT = 4000;
const MATCH_CACHE_SIZE = 64;
/** The highest count a Uint8Array holds: past it, intersect() counts in a Uint16Array. */
const MAX_UINT8 = 0xff;
const TOKEN_CACHE_SIZE = 256;

/** The distinct folded words of `text` (see fold() in normalize.ts), in order of first appearance. */
export const tokenize = (text: string): readonly string[] => {
  const seen = new Set<string>();
  for (const [token] of fold(text).matchAll(WORD)) {
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH) continue;
    seen.add(token);
    if (seen.size >= MAX_TOKENS_PER_DOCUMENT) break;
  }
  return [...seen];
};

/** The distinct words a document is indexed by: those of its text, and those of its attachments' names. */
const documentWords = (words: readonly string[], attachments: readonly string[] | undefined): readonly string[] =>
  attachments?.length ? [...new Set([...words, ...tokenize(attachments.join(" "))])] : words;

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

/** The tail is packed once it holds this many postings and at least as many as the packed part. */
export const PACK_AFTER = 1_000_000;

/** Compact once at least this many documents are removed (and they are at least half of all). */
export const COMPACT_AFTER = 10_000;

/** The documents matching a term: indexed by document number, 1 for a match. */
export type DocumentSet = Readonly<Uint8Array | Uint16Array>;

/**
 * A document to add: its key, its tokens (from tokenize()), the names of its
 * attachments (missing: unknown), and whether it is to be read again.
 */
export type IndexEntry = readonly [
  key: string,
  tokens: readonly string[],
  attachments?: readonly string[],
  stale?: boolean,
];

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
  /** Whether `key` should be read again: stored before attachments were recorded, or added as stale. */
  readonly isStale: (key: string) => boolean;
  /** Add or replace documents. */
  readonly addAll: (entries: readonly IndexEntry[]) => void;
  /** Pack the postings added since the last time into the compact part: after a burst of additions. */
  readonly pack: () => void;
  readonly removeAll: (keys: readonly string[]) => void;
  /**
   * The documents matching a query term, or null if none can. Every word of the
   * term must occur as a token prefix (or match a token, for words with `*`); in
   * an exact (quoted) term, all words but the last must occur whole. Word order
   * is not checked.
   */
  readonly match: (term: { readonly value: string; readonly exact?: boolean }) => DocumentSet | null;
  /** The whole index, packed, to store and restore() later instead of adding every document again. */
  readonly snapshot: () => BodySnapshot;
  /** Replace what the index holds with a snapshot; false (and nothing changed) if it is not a valid one. */
  readonly restore: (snapshot: unknown) => boolean;
}

/**
 * Bumped when the snapshot's layout or its words change: older snapshots are
 * then rebuilt from the stored words. 2: ß spelled out as "ss", and the words
 * of attachment names added. 3: documents marked stale.
 */
export const SNAPSHOT_FORMAT = 3;

/**
 * The index as stored: structured-clonable, so IndexedDB takes it as it is.
 * Documents and tokens by number; `keys` is null for removed documents, and
 * `attached` is 1, 0 or -1 (unknown) per document, `stale` 1 for a stale one.
 */
export interface BodySnapshot {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly keys: readonly (string | null)[];
  readonly attached: Int8Array;
  readonly stale: Uint8Array;
  /** The tokens, joined by spaces: they are runs of letters and digits. */
  readonly tokens: string;
  readonly starts: Uint32Array;
  readonly packed: Uint32Array;
}

const isKeyList = (keys: unknown): keys is readonly (string | null)[] =>
  Array.isArray(keys) && keys.every((key) => key === null || typeof key === "string");

/** Whether `value` is a typed array of `type` holding one entry per document. */
const isPerDocument = (value: unknown, type: typeof Int8Array | typeof Uint8Array, documents: number): boolean =>
  value instanceof type && value.length === documents;

/** Whether a stored value has the shape of a snapshot; fits() checks that its parts agree. */
const isSnapshot = (value: unknown): value is BodySnapshot => {
  if (typeof value !== "object" || value === null) return false;
  const { format, keys, attached, stale, tokens, starts, packed } = value as Readonly<Record<string, unknown>>;
  return (
    format === SNAPSHOT_FORMAT &&
    isKeyList(keys) &&
    isPerDocument(attached, Int8Array, keys.length) &&
    isPerDocument(stale, Uint8Array, keys.length) &&
    typeof tokens === "string" &&
    starts instanceof Uint32Array &&
    packed instanceof Uint32Array
  );
};

/**
 * Whether the postings of a snapshot fit its tokens and documents (else they
 * would point out of bounds), and no key is there twice.
 */
const fits = ({ keys, starts, packed }: BodySnapshot, tokenCount: number): boolean =>
  new Set(keys.filter((key) => key !== null)).size === keys.filter((key) => key !== null).length &&
  starts.length === tokenCount + 1 &&
  starts[0] === 0 &&
  starts[tokenCount] === packed.length &&
  starts.every((start, i) => i === 0 || start >= (starts[i - 1] ?? 0)) &&
  packed.every((doc) => doc < keys.length);

const ATTACHED_CODE = { yes: 1, no: 0, unknown: -1 } as const;

interface TokenCacheEntry {
  readonly ids: number[];
  readonly test: (token: string) => boolean;
  /** How many tokens of the vocabulary `ids` covers. */
  upTo: number;
}

/** `compactAfter` and `packAfter`: see COMPACT_AFTER and PACK_AFTER; tests set them lower. */
export const createBodyIndex = ({
  compactAfter = COMPACT_AFTER,
  packAfter = PACK_AFTER,
}: { readonly compactAfter?: number; readonly packAfter?: number } = {}): BodyIndex => {
  const tokenIds = new Map<string, number>();
  const tokens: string[] = [];
  // The packed postings: the documents of token id t are packed[starts[t]] up to
  // packed[starts[t + 1]]. Token ids from starts.length - 1 on have none packed.
  let packed: Uint32Array = new Uint32Array(0);
  let starts: Uint32Array = new Uint32Array(1);
  // The documents added since, per token id; and how many there are in all.
  let tail: (number[] | undefined)[] = [];
  let tailSize = 0;
  const keys: (string | null)[] = [];
  const docs = new Map<string, number>();
  const attached: (boolean | undefined)[] = [];
  const stale: boolean[] = [];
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
    stale[doc] = false;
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
      stale[next] = stale[doc] ?? false;
      docs.set(key, next);
      next++;
    }
    keys.length = next;
    attached.length = next;
    stale.length = next;
    return renumbered;
  };

  /**
   * A tail for `size` tokens. Filled, not left empty: written at scattered
   * token ids, an empty array would turn sparse, and much slower to write.
   */
  const emptyTail = (size: number): (number[] | undefined)[] =>
    Array.from<number[] | undefined>({ length: size }).fill(undefined);

  /** Call `fn` with each document of token `id`, in ascending order: the packed ones, then the tail. */
  const forEachDocument = (id: number, fn: (doc: number) => void): void => {
    for (let i = packedStart(id), end = packedEnd(id); i < end; i++) fn(packed[i] ?? 0);
    for (const doc of tail[id] ?? []) fn(doc);
  };

  /**
   * Pack every posting into new typed arrays, with documents renumbered by
   * `renumbered` (-1 drops one), and drop the tokens no document has left:
   * token ids change.
   */
  const repack = (renumbered: Int32Array): void => {
    const counts = new Uint32Array(tokens.length);
    let total = 0;
    for (let id = 0; id < tokens.length; id++) {
      forEachDocument(id, (doc) => {
        if ((renumbered[doc] ?? -1) >= 0) counts[id] = (counts[id] ?? 0) + 1;
      });
      total += counts[id] ?? 0;
    }
    const kept = tokens.filter((_, id) => (counts[id] ?? 0) > 0);
    const nextPacked = new Uint32Array(total);
    const nextStarts = new Uint32Array(kept.length + 1);
    let at = 0;
    let next = 0;
    for (let id = 0; id < tokens.length; id++) {
      if (counts[id] === 0) continue;
      nextStarts[next++] = at;
      forEachDocument(id, (doc) => {
        const target = renumbered[doc] ?? -1;
        if (target >= 0) nextPacked[at++] = target;
      });
    }
    nextStarts[next] = at;
    packed = nextPacked;
    starts = nextStarts;
    tail = emptyTail(tokens.length);
    tailSize = 0;
    tokens.length = 0;
    tokenIds.clear();
    for (const token of kept) {
      tokenIds.set(token, tokens.length);
      tokens.push(token);
    }
  };

  /** Pack the tail into new typed arrays, token ids and document numbers unchanged: copies whole runs. */
  const packTail = (): void => {
    const nextStarts = new Uint32Array(tokens.length + 1);
    const nextPacked = new Uint32Array(packed.length + tailSize);
    let at = 0;
    for (let id = 0; id < tokens.length; id++) {
      nextStarts[id] = at;
      const start = packedStart(id);
      const end = packedEnd(id);
      nextPacked.set(packed.subarray(start, end), at);
      at += end - start;
      const added = tail[id] ?? [];
      nextPacked.set(added, at);
      at += added.length;
    }
    nextStarts[tokens.length] = at;
    packed = nextPacked;
    starts = nextStarts;
    tail = emptyTail(tokens.length);
    tailSize = 0;
  };

  /** Pack the tail once it is large: at least packAfter postings, and as many as are packed (so packing stays linear). */
  const packIfLarge = (): void => {
    if (tailSize >= packAfter && tailSize >= packed.length) packTail();
  };

  /**
   * Once removed documents (deleted, or replaced by a newer read of their text)
   * make up half of all, renumber the rest from 0 and drop the removed ones from
   * the postings, and the words no document has left from the vocabulary.
   * Otherwise their slots would grow every per-query array for the whole session.
   */
  const compact = (): void => {
    if (removed < compactAfter || removed < docs.size) return;
    repack(renumberDocuments());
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

  /** Where the packed documents of token `id` start and end; none for tokens added since. */
  const packedStart = (id: number): number => (id + 1 < starts.length ? (starts[id] ?? 0) : 0);
  const packedEnd = (id: number): number => (id + 1 < starts.length ? (starts[id + 1] ?? 0) : 0);

  /**
   * The documents containing a token of every list in `lists`, as a set indexed
   * by document number (1 = in it). One counter per document: list i moves it
   * from i to i + 1, so it reaches the end only if every list has it.
   */
  const intersect = (lists: readonly (readonly number[])[]): DocumentSet => {
    const set = lists.length <= MAX_UINT8 ? new Uint8Array(keys.length) : new Uint16Array(keys.length);
    /** Move the documents in `docs` that every list before `list` has on to `list + 1`. */
    /**
     * Move the documents of token `id` that every list before `list` has on to
     * `list + 1`: the packed run, then the tail. The hot loop of text search, so
     * no callback per posting.
     */
    const count = (id: number, list: number): void => {
      for (let i = packedStart(id), end = packedEnd(id); i < end; i++) {
        const doc = packed[i] ?? 0;
        if (set[doc] === list) set[doc] = list + 1;
      }
      for (const doc of tail[id] ?? []) if (set[doc] === list) set[doc] = list + 1;
    };
    for (const [list, ids] of lists.entries()) for (const id of ids) count(id, list);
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

  /**
   * Add one document: number it, and add it to the postings of each of its tokens
   * and of the words of its attachments' names.
   */
  const addDocument = ([key, words, attachments, isStale = false]: IndexEntry): void => {
    forget(key);
    const doc = keys.length;
    keys.push(key);
    attached[doc] = attachments ? attachments.length > 0 : undefined;
    stale[doc] = isStale;
    docs.set(key, doc);
    const indexed = documentWords(words, attachments);
    for (const word of indexed) {
      const known = tokenIds.get(word);
      const id = known ?? tokens.length;
      if (known === undefined) {
        tokenIds.set(word, id);
        tokens.push(word);
      }
      const added = tail[id];
      if (added) added.push(doc);
      else tail[id] = [doc];
    }
    tailSize += indexed.length;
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
      return doc !== undefined && (attached[doc] === undefined || stale[doc] === true);
    },

    addAll(entries) {
      if (entries.length === 0) return;
      entries.forEach(addDocument);
      compact();
      packIfLarge();
      changed();
    },

    pack() {
      if (tailSize > 0) packTail();
    },

    removeAll(list) {
      const forgotten = list.map(forget);
      if (!forgotten.includes(true)) return;
      compact();
      changed();
    },

    snapshot() {
      if (tailSize > 0) packTail();
      return {
        format: SNAPSHOT_FORMAT,
        keys: [...keys],
        attached: Int8Array.from(keys, (_, doc) => {
          const has = attached[doc];
          if (has === undefined) return ATTACHED_CODE.unknown;
          return has ? ATTACHED_CODE.yes : ATTACHED_CODE.no;
        }),
        stale: Uint8Array.from(keys, (_, doc) => (stale[doc] ? 1 : 0)),
        tokens: tokens.join(" "),
        starts,
        packed,
      };
    },

    restore(snapshot) {
      if (!isSnapshot(snapshot)) return false;
      const restoredTokens = snapshot.tokens ? snapshot.tokens.split(" ") : [];
      if (!fits(snapshot, restoredTokens.length)) return false;
      tokens.length = 0;
      tokenIds.clear();
      for (const token of restoredTokens) {
        tokenIds.set(token, tokens.length);
        tokens.push(token);
      }
      keys.length = 0;
      attached.length = 0;
      stale.length = 0;
      docs.clear();
      removed = 0;
      for (const [doc, key] of snapshot.keys.entries()) {
        keys.push(key);
        const code = snapshot.attached[doc];
        attached.push(code === ATTACHED_CODE.unknown || key === null ? undefined : code === ATTACHED_CODE.yes);
        stale.push(key !== null && snapshot.stale[doc] === 1);
        if (key === null) removed++;
        else docs.set(key, doc);
      }
      starts = snapshot.starts;
      packed = snapshot.packed;
      tail = emptyTail(tokens.length);
      tailSize = 0;
      tokenCache = new Map();
      changed();
      return true;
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
