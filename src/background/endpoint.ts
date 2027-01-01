// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background side of the popup's search port (messages: protocol.ts).
// A search may pass `limit` (1..MAX_LIMIT, default 50) and `sort` (core/sort.ts). A result carries a
// `snippet` when terms matched in the message text, and `status` carries the
// text index's progress as `status.text`. Results that matched a quoted phrase
// only in the text are checked against it (core/phrase.ts); the total then
// counts unchecked matches too, so it is only an upper bound (`approximate`).

import { cell } from "../core/cell.ts";
import type { Highlighted } from "../core/display.ts";
import type { SearchOutcome, SearchResult } from "../core/search.ts";
import { normalizeSort, type Sort } from "../core/sort.ts";
import { createSearchSession, type IndexSnapshot, type SearchSession } from "../core/session.ts";
import type { BodyIndex } from "../core/body-index.ts";
import { isCheckablePhrase } from "../core/phrase.ts";
import type { MessageRecord } from "../core/record.ts";
import { highlightAll } from "../core/snippet.ts";
import type { StoredText } from "./body-service.ts";
import { parseQuery, searchesText } from "../core/query.ts";
import { buildVocabulary, suggest, type Vocabulary } from "../core/suggest.ts";
import type { BackgroundMessage, HeaderStatus, Status, TextStatus } from "../protocol.ts";
import type { Port } from "../thunderbird.ts";
import { throttle, type Throttled } from "./async.ts";

export const STATUS_THROTTLE_MS = 250;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;
/** Longer queries are cut: nobody types them, and matching cost grows with their length. */
export const MAX_QUERY_LENGTH = 1000;

/** While the index changes (indexing), the vocabulary for suggestions is rebuilt at most this often. */
export const VOCABULARY_REFRESH_MS = 2000;

/** What the endpoint needs of the index service (background/service.ts). */
export interface HeaderSource {
  readonly index: { readonly snapshot: () => IndexSnapshot; readonly get: (id: number) => MessageRecord | undefined };
  readonly status: () => HeaderStatus;
  readonly subscribe: (fn: () => void) => () => void;
}

/** What the endpoint needs of the text service (background/body-service.ts). */
export interface TextSource {
  readonly index: BodyIndex;
  readonly status: () => TextStatus;
  readonly subscribe: (fn: () => void) => () => void;
  readonly snippets: (results: readonly SearchResult[]) => Promise<ReadonlyMap<number, Highlighted>>;
  readonly phraseMisses: (results: readonly SearchResult[]) => Promise<ReadonlySet<number>>;
  readonly storedText: (key: string) => Promise<StoredText | null>;
}

export interface SearchEndpoint {
  readonly connect: (port: Port) => void;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** The query, result limit and sort of a search request, with malformed or out-of-range values replaced. */
export const searchRequest = (
  message: Readonly<Record<string, unknown>>,
): { readonly query: string; readonly limit: number; readonly sort: Sort } => {
  const { query, limit, sort } = message;
  return {
    query: typeof query === "string" ? query.slice(0, MAX_QUERY_LENGTH) : "",
    limit: typeof limit === "number" && Number.isInteger(limit) ? clamp(limit, 1, MAX_LIMIT) : DEFAULT_LIMIT,
    sort: normalizeSort(sort),
  };
};

/**
 * At most this many results are checked for a phrase per search: each costs
 * reading its stored text. Past it, fewer results than asked for may be shown.
 */
export const MAX_PHRASE_CHECKS = 400;
/** When checked results drop out, the search is run again for this many times more. */
const PHRASE_REFILL_FACTOR = 4;

interface CheckedOutcome {
  readonly total: number;
  readonly results: readonly SearchResult[];
  /** Whether `total` counts matches whose phrase was not checked. */
  readonly approximate: boolean;
}

/**
 * Search, and drop the results whose quoted phrase is not in their text. As
 * long as results drop out, fewer than `limit` are left and more could be
 * found, search again for more, until MAX_PHRASE_CHECKS results are checked.
 */
const searchChecked = async ({
  run,
  limit,
  misses,
  hasPhrase,
}: {
  readonly run: (limit: number) => SearchOutcome;
  readonly limit: number;
  readonly misses: (results: readonly SearchResult[]) => Promise<ReadonlySet<number>>;
  /** Whether the query has a phrase to check in the text at all. */
  readonly hasPhrase: boolean;
}): Promise<CheckedOutcome> => {
  // The ids checked so far: the index may change between rounds, so not just the first results.
  const round = async (
    fetch: number,
    missed: ReadonlySet<number>,
    checked: ReadonlySet<number>,
  ): Promise<CheckedOutcome> => {
    const { total, results } = run(fetch);
    const unchecked = results.filter((result) => result.bodyPhrases.length && !checked.has(result.record.id));
    const newMisses = unchecked.length ? await misses(unchecked) : new Set<number>();
    const allMissed = new Set([...missed, ...newMisses]);
    const allChecked = new Set([...checked, ...unchecked.map(({ record }) => record.id)]);
    const kept = results.filter(({ record }) => !allMissed.has(record.id));
    const done = kept.length >= limit || results.length < fetch || fetch >= MAX_PHRASE_CHECKS;
    if (!done) return round(Math.min(fetch * PHRASE_REFILL_FACTOR, MAX_PHRASE_CHECKS), allMissed, allChecked);
    return {
      total: total - allMissed.size,
      results: kept.slice(0, limit),
      approximate: hasPhrase && total > results.length,
    };
  };
  return round(limit, new Set(), new Set());
};

interface CachedVocabulary {
  readonly version: number;
  readonly builtAt: number;
  readonly vocabulary: Vocabulary;
}

/**
 * The suggestion vocabulary of the index. Building it takes ~100 ms on 100k
 * messages, so after an index change the old one is served and a new one built
 * right after, at most every `refreshMs`. Only the very first request waits.
 */
const createVocabularyCache = (
  index: HeaderSource["index"],
  refreshMs: number,
  clock: () => number = Date.now,
): (() => Vocabulary) => {
  const cached = cell<CachedVocabulary | null>(null);
  const pending = cell(false);
  const build = (): Vocabulary => {
    const { version, entries } = index.snapshot();
    const now = clock();
    const vocabulary = buildVocabulary(entries, now);
    cached.set({ version, builtAt: now, vocabulary });
    return vocabulary;
  };
  const isOutdated = (current: CachedVocabulary): boolean =>
    !pending.get() && current.version !== index.snapshot().version && clock() - current.builtAt >= refreshMs;
  return () => {
    const current = cached.get();
    if (!current) return build();
    if (isOutdated(current)) {
      pending.set(true);
      setTimeout(() => {
        pending.set(false);
        build();
      });
    }
    return current.vocabulary;
  };
};

/** The cursor of a suggest request, kept within the query. */
const cursorOf = (message: Readonly<Record<string, unknown>>, query: string): number => {
  const { cursor } = message;
  return typeof cursor === "number" && Number.isInteger(cursor) ? clamp(cursor, 0, query.length) : query.length;
};

/** The values of the terms of `query` that match in message text: what a preview marks. */
const textValuesOf = (query: string): readonly string[] =>
  parseQuery(query)
    .terms.filter((term) => !term.negate && searchesText(term))
    .map(({ value }) => value);

const seqOf = (message: Readonly<Record<string, unknown>>): number =>
  typeof message["seq"] === "number" ? message["seq"] : 0;

/** `bodies` (background/body-service.ts) is optional: without it, only headers are searched. */
export const createSearchEndpoint = ({
  service,
  bodies = null,
  ready,
  statusThrottleMs = 0,
  vocabularyRefreshMs = VOCABULARY_REFRESH_MS,
}: {
  readonly service: HeaderSource;
  readonly bodies?: TextSource | null;
  readonly ready: Promise<unknown>;
  readonly statusThrottleMs?: number;
  readonly vocabularyRefreshMs?: number;
}): SearchEndpoint => {
  const vocabulary = createVocabularyCache(service.index, vocabularyRefreshMs);
  // Build it before the first request, once the index is loaded.
  void ready.then(() => setTimeout(vocabulary));
  /** One search request: the results, with their phrases checked if there is a text index. */
  const searchOnce = (
    session: SearchSession,
    { query, limit, sort }: ReturnType<typeof searchRequest>,
  ): Promise<CheckedOutcome> => {
    const snapshot = service.index.snapshot();
    const body = bodies?.index ?? null;
    const run = (fetch: number): SearchOutcome => session.search(snapshot, query, { limit: fetch, body, sort });
    if (!bodies) return Promise.resolve({ ...run(limit), approximate: false });
    const misses = (results: readonly SearchResult[]): Promise<ReadonlySet<number>> =>
      bodies.phraseMisses(results).catch(() => new Set<number>());
    const hasPhrase = parseQuery(query).terms.some(
      (term) => !term.negate && term.exact && searchesText(term) && isCheckablePhrase(term.value),
    );
    return searchChecked({ run, limit, misses, hasPhrase });
  };
  /** The stored text of message `id`, with what `query` matches in it. */
  const previewOf = async (
    id: number,
    query: string,
  ): Promise<{ readonly text: string | null; readonly positions: readonly number[]; readonly truncated: boolean }> => {
    const key = service.index.get(id)?.headerMessageId;
    const stored = bodies && key ? await bodies.storedText(key).catch(() => null) : null;
    if (!stored) return { text: null, positions: [], truncated: false };
    return { ...stored, positions: highlightAll(stored.text, textValuesOf(query)) };
  };

  const status = (): Status => (bodies ? { ...service.status(), text: bodies.status() } : service.status());

  return {
    connect(port) {
      const session = createSearchSession();
      // Searches are answered asynchronously, so the popup may be gone by then.
      const connected = cell(true);
      const post = (message: BackgroundMessage): void => {
        if (connected.get()) port.postMessage(message);
      };
      const sendStatus = (): void => {
        post({ type: "status", status: status() });
      };
      const send: Throttled<[]> = statusThrottleMs
        ? throttle(sendStatus, statusThrottleMs)
        : { call: sendStatus, cancel: () => undefined };
      const unsubscribe = [service.subscribe(send.call), bodies?.subscribe(send.call)];
      port.onDisconnect.addListener(() => {
        connected.set(false);
        send.cancel();
        unsubscribe.forEach((fn) => fn?.());
      });

      const answerSuggest = async (message: Readonly<Record<string, unknown>>): Promise<void> => {
        await ready;
        const { query } = searchRequest(message);
        post({
          type: "suggestions",
          seq: seqOf(message),
          ...suggest({ input: query, cursor: cursorOf(message, query), vocabulary: vocabulary() }),
        });
      };

      const answerSearch = async (message: Readonly<Record<string, unknown>>): Promise<void> => {
        await ready;
        const request = searchRequest(message);
        const { query } = request;
        const { total, results, approximate } = await searchOnce(session, request);
        const snippets = bodies
          ? await bodies.snippets(results).catch(() => new Map<number, Highlighted>())
          : new Map<number, Highlighted>();
        post({
          type: "results",
          seq: seqOf(message),
          query,
          total,
          ...(approximate ? { approximate } : {}),
          results: results.map(({ record, highlights }) => {
            const snippet = snippets.get(record.id);
            return { record, highlights, ...(snippet ? { snippet } : {}) };
          }),
          status: status(),
        });
      };

      const answerPreview = async (message: Readonly<Record<string, unknown>>): Promise<void> => {
        await ready;
        const { id } = message;
        if (typeof id !== "number" || !Number.isInteger(id)) return;
        post({ type: "preview", seq: seqOf(message), id, ...(await previewOf(id, searchRequest(message).query)) });
      };

      port.onMessage.addListener((message) => {
        if (!isRecord(message)) return;
        if (message["type"] === "suggest") void answerSuggest(message);
        else if (message["type"] === "search") void answerSearch(message);
        else if (message["type"] === "preview") void answerPreview(message);
      });
    },
  };
};
