// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background side of the popup's search port (messages: protocol.ts).
// A search may pass `limit` (1..MAX_LIMIT, default 50). A result carries a
// `snippet` when terms matched in the message text, and `status` carries the
// text index's progress as `status.text`.

import { cell } from "../core/cell.ts";
import type { Highlighted } from "../core/display.ts";
import type { SearchResult } from "../core/search.ts";
import { createSearchSession, type IndexSnapshot } from "../core/session.ts";
import type { BodyIndex } from "../core/body-index.ts";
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
  readonly index: { readonly snapshot: () => IndexSnapshot };
  readonly status: () => HeaderStatus;
  readonly subscribe: (fn: () => void) => () => void;
}

/** What the endpoint needs of the text service (background/body-service.ts). */
export interface TextSource {
  readonly index: BodyIndex;
  readonly status: () => TextStatus;
  readonly subscribe: (fn: () => void) => () => void;
  readonly snippets: (results: readonly SearchResult[]) => Promise<ReadonlyMap<number, Highlighted>>;
}

export interface SearchEndpoint {
  readonly connect: (port: Port) => void;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** The query and result limit of a search request, with malformed or out-of-range values replaced. */
export const searchRequest = (
  message: Readonly<Record<string, unknown>>,
): { readonly query: string; readonly limit: number } => {
  const { query, limit } = message;
  return {
    query: typeof query === "string" ? query.slice(0, MAX_QUERY_LENGTH) : "",
    limit: typeof limit === "number" && Number.isInteger(limit) ? clamp(limit, 1, MAX_LIMIT) : DEFAULT_LIMIT,
  };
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
        const { query, limit } = searchRequest(message);
        const { total, results } = session.search(service.index.snapshot(), query, {
          limit,
          body: bodies?.index ?? null,
        });
        const snippets = bodies
          ? await bodies.snippets(results).catch(() => new Map<number, Highlighted>())
          : new Map<number, Highlighted>();
        post({
          type: "results",
          seq: seqOf(message),
          query,
          total,
          results: results.map(({ record, highlights }) => {
            const snippet = snippets.get(record.id);
            return { record, highlights, ...(snippet ? { snippet } : {}) };
          }),
          status: status(),
        });
      };

      port.onMessage.addListener((message) => {
        if (!isRecord(message)) return;
        if (message["type"] === "suggest") void answerSuggest(message);
        else if (message["type"] === "search") void answerSearch(message);
      });
    },
  };
};
