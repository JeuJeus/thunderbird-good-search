import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSearchEndpoint,
  searchRequest,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_QUERY_LENGTH,
  type HeaderSource,
  type TextSource,
} from "../../src/background/endpoint.ts";
import { createMessageIndex, type MessageIndex } from "../../src/background/message-index.ts";
import { createBodyIndex, tokenize } from "../../src/core/body-index.ts";
import { normalize } from "../../src/core/normalize.ts";
import { hasPhrase } from "../../src/core/phrase.ts";
import { cell } from "../../src/core/cell.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import type { BackgroundMessage, IndexState } from "../../src/protocol.ts";
import type { Port } from "../../src/thunderbird.ts";
import { event } from "../fakes/thunderbird.ts";
import { messageRecord, must } from "../fakes/records.ts";
import { recorder } from "../fakes/recorder.ts";

const rec = (id: number, subject: string, fields: Partial<MessageRecord> = {}): MessageRecord =>
  messageRecord({ id, subject, author: "Ann", folder: "INBOX", folderId: "f", date: id, ...fields });

const tick = (ms?: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A port that records what the endpoint posts; once `disconnect` is called, posting throws. */
const fakePort = () => {
  const sent = recorder<BackgroundMessage>();
  const gone = cell(false);
  const onMessage = event<[unknown]>();
  const onDisconnect = event();
  const port: Port = {
    name: "search",
    postMessage: (message) => {
      if (gone.get()) throw new Error("Attempt to postMessage on disconnected port");
      sent.add(message as BackgroundMessage);
    },
    onMessage,
    onDisconnect,
  };
  return {
    port,
    sent: () => sent.all(),
    ask: (message: unknown) => onMessage.fire(message),
    disconnect: async () => {
      gone.set(true);
      await onDisconnect.fire();
    },
  };
};

const repliesOf = <T extends BackgroundMessage["type"]>(
  sent: readonly BackgroundMessage[],
  type: T,
): readonly Extract<BackgroundMessage, { readonly type: T }>[] =>
  sent.filter((message): message is Extract<BackgroundMessage, { readonly type: T }> => message.type === type);

const fakeService = (records: readonly MessageRecord[]) => {
  const index = createMessageIndex();
  index.upsert(records);
  const state = cell<IndexState>("ready");
  const subscribers = cell<ReadonlySet<() => void>>(new Set());
  const service: HeaderSource & { readonly index: MessageIndex } = {
    index,
    status: () => ({ state: state.get(), messages: index.size(), foldersDone: 1, foldersTotal: 1 }),
    subscribe: (fn) => {
      subscribers.update((all) => new Set([...all, fn]));
      return () => {
        subscribers.update((all) => new Set([...all].filter((other) => other !== fn)));
      };
    },
  };
  return { service, state, subscribers: () => [...subscribers.get()] };
};

test("answers a search with plain results, echoing the sequence number", async () => {
  const { service } = fakeService([rec(1, "invoice"), rec(2, "other")]);
  const { port, sent, ask } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  await ask({ type: "search", query: "inv", seq: 3 });
  await tick();
  const reply = must(repliesOf(sent(), "results")[0]);
  assert.equal(reply.seq, 3);
  assert.equal(reply.total, 1);
  assert.deepEqual(must(reply.results[0]).record.id, 1);
  assert.deepEqual(must(reply.results[0]).highlights, { subject: [0, 1, 2] });
  assert.equal(reply.status.state, "ready");
});

test("pushes status updates while connected and stops after disconnect", async () => {
  const { service, state, subscribers } = fakeService([]);
  const { port, sent, disconnect } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  assert.equal(subscribers().length, 1);
  state.set("indexing");
  must(subscribers()[0])();
  assert.equal(must(repliesOf(sent(), "status").at(-1)).status.state, "indexing");
  await disconnect();
  assert.equal(subscribers().length, 0);
});

test("with a body index, results that matched in the text carry a snippet", async () => {
  const { service } = fakeService([
    rec(1, "order", { headerMessageId: "m1" }),
    rec(2, "radon", { headerMessageId: "m2" }),
  ]);
  const index = createBodyIndex();
  index.addAll([["m1", tokenize("your radon regard")]]);
  const bodies: TextSource = {
    index,
    status: () => ({ state: "indexing", done: 1, total: 2 }),
    subscribe: () => () => undefined,
    snippets: (results) =>
      Promise.resolve(
        new Map(
          results
            .filter((r) => r.bodyTerms.length)
            .map((r) => [r.record.id, { text: "your radon regard", positions: [5] }] as const),
        ),
      ),
    phraseMisses: () => Promise.resolve(new Set()),
    storedText: () => Promise.resolve(null),
  };
  const { port, sent, ask } = fakePort();
  createSearchEndpoint({ service, bodies, ready: Promise.resolve() }).connect(port);
  await ask({ type: "search", query: "radon", seq: 1 });
  await tick();
  const reply = must(repliesOf(sent(), "results")[0]);
  assert.deepEqual(
    reply.results.map((r) => r.record.id),
    [2, 1],
  );
  assert.equal(must(reply.results[0]).snippet, undefined);
  assert.deepEqual(must(reply.results[1]).snippet, { text: "your radon regard", positions: [5] });
  assert.deepEqual(reply.status.text, { state: "indexing", done: 1, total: 2 });
  assert.equal(reply.query, "radon");
});

test("nothing is posted to a port after it disconnects", async () => {
  const { service, subscribers } = fakeService([rec(1, "invoice")]);
  const { port, sent, ask, disconnect } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve(), statusThrottleMs: 5 }).connect(port);
  must(subscribers()[0])();
  const asked = ask({ type: "search", query: "inv", seq: 1 });
  await disconnect();
  await asked;
  await tick(20);
  assert.deepEqual(sent(), []);
});

test("searchRequest replaces malformed values and clamps the limit", () => {
  assert.deepEqual(searchRequest({ query: "inv", limit: 10 }), { query: "inv", limit: 10, sort: "relevance" });
  assert.deepEqual(searchRequest({ query: 42, limit: "10", sort: "date" }), {
    query: "",
    limit: DEFAULT_LIMIT,
    sort: "relevance",
  });
  assert.equal(searchRequest({ sort: "oldest" }).sort, "oldest");
  assert.equal(searchRequest({ limit: 1e9 }).limit, MAX_LIMIT);
  assert.equal(searchRequest({ limit: -3 }).limit, 1);
  assert.equal(searchRequest({ query: "x".repeat(5000) }).query.length, MAX_QUERY_LENGTH);
});

test("a malformed search is answered instead of crashing the handler", async () => {
  const { service } = fakeService([rec(1, "invoice")]);
  const { port, sent, ask } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  await ask({ type: "search", query: { evil: true }, seq: 1 });
  await tick();
  assert.equal(must(repliesOf(sent(), "results")[0]).total, 1);
});

test("answers a suggestion request for the word at the cursor, from the index's values", async () => {
  const { service } = fakeService([rec(1, "x", { author: "Ann <ann@example.com>" })]);
  const { port, sent, ask } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  await ask({ type: "suggest", query: "from:an inv", cursor: 7, seq: 4 });
  await tick();
  const reply = must(repliesOf(sent(), "suggestions")[0]);
  assert.equal(reply.seq, 4);
  assert.deepEqual([reply.start, reply.end], [0, 7]);
  assert.deepEqual(
    reply.items.map((i) => i.insert),
    ["from:ann@example.com "],
  );
});

test("the suggestion vocabulary follows index changes, rebuilt after answering", async () => {
  const { service } = fakeService([rec(1, "x", { author: "Ann <ann@example.com>" })]);
  const { port, sent, ask } = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve(), vocabularyRefreshMs: 0 }).connect(port);
  const suggestions = async (seq: number): Promise<readonly string[]> => {
    await ask({ type: "suggest", query: "from:bea", seq });
    await tick();
    await tick();
    return must(repliesOf(sent(), "suggestions").at(-1)).items.map((i) => i.insert);
  };
  await suggestions(1);
  service.index.upsert([rec(2, "y", { author: "Bea <bea@example.com>" })]);
  assert.deepEqual(await suggestions(2), [], "the old vocabulary answers at once");
  assert.deepEqual(await suggestions(3), ["from:bea@example.com "]);
});

/** Records 1..count, whose texts are `textOf(id)`, and a text source that checks phrases against them. */
const withTexts = (count: number, textOf: (id: number) => string) => {
  const records = Array.from({ length: count }, (_, i) => rec(i + 1, "order", { headerMessageId: `m${i + 1}` }));
  const { service } = fakeService(records);
  const index = createBodyIndex();
  index.addAll(records.map(({ id }) => [`m${id}`, tokenize(textOf(id))] as const));
  const checked = recorder<number>();
  const bodies: TextSource = {
    index,
    status: () => ({ state: "ready", done: count, total: count }),
    subscribe: () => () => undefined,
    snippets: () => Promise.resolve(new Map()),
    phraseMisses: (results) => {
      results.forEach(({ record }) => {
        checked.add(record.id);
      });
      const misses = results.filter((r) => !r.bodyPhrases.every((p) => hasPhrase(normalize(textOf(r.record.id)), p)));
      return Promise.resolve(new Set(misses.map(({ record }) => record.id)));
    },
    storedText: (key) => {
      const id = Number(key.slice(1));
      return Promise.resolve(id >= 1 && id <= count ? { text: textOf(id), truncated: false } : null);
    },
  };
  return { service, bodies, checked };
};

const resultsFor = async (endpoint: ReturnType<typeof createSearchEndpoint>, query: string, limit: number) => {
  const { port, sent, ask } = fakePort();
  endpoint.connect(port);
  await ask({ type: "search", query, seq: 1, limit });
  await tick();
  return must(repliesOf(sent(), "results")[0]);
};

test("results whose quoted phrase is not in their text are dropped, and others found to fill in", async () => {
  // The newest five have both words, but apart; the older ones the phrase.
  const { service, bodies, checked } = withTexts(10, (id) => (id > 5 ? "regard to radon" : "radon regard"));
  const endpoint = createSearchEndpoint({ service, bodies, ready: Promise.resolve() });
  const reply = await resultsFor(endpoint, '"radon regard"', 2);
  assert.deepEqual(
    reply.results.map((r) => r.record.id),
    [5, 4],
  );
  assert.equal(reply.total, 10 - 5, "the ones found not to match are not counted");
  assert.equal(reply.approximate, true, "the rest were not checked");
  assert.deepEqual(
    [...checked.all()].sort((a, b) => a - b),
    [3, 4, 5, 6, 7, 8, 9, 10],
  );
});

test("a query without a phrase in the text is not checked, and its total is exact", async () => {
  const { service, bodies, checked } = withTexts(4, () => "regard to radon");
  const endpoint = createSearchEndpoint({ service, bodies, ready: Promise.resolve() });
  const reply = await resultsFor(endpoint, "radon regard", 2);
  assert.equal(reply.results.length, 2);
  assert.equal(reply.total, 4);
  assert.equal(reply.approximate, undefined);
  assert.deepEqual(checked.all(), []);
});

test("a preview gives the stored text of a message, with what the query matches in the text marked", async () => {
  const { service, bodies } = withTexts(2, (id) => (id === 1 ? "Your Radon Regard ships" : "nothing"));
  const endpoint = createSearchEndpoint({ service, bodies, ready: Promise.resolve() });
  const { port, sent, ask } = fakePort();
  endpoint.connect(port);
  await ask({ type: "preview", id: 1, query: "from:ann radon -ships", seq: 7 });
  await ask({ type: "preview", id: 99, query: "radon", seq: 8 });
  await ask({ type: "preview", id: "1", query: "radon", seq: 9 });
  await tick();
  const [first, unknown, ...rest] = repliesOf(sent(), "preview");
  assert.deepEqual(first, {
    type: "preview",
    seq: 7,
    id: 1,
    text: "Your Radon Regard ships",
    positions: [5, 6, 7, 8, 9],
    truncated: false,
  });
  assert.deepEqual(unknown, { type: "preview", seq: 8, id: 99, text: null, positions: [], truncated: false });
  assert.deepEqual(rest, [], "a malformed request gets no answer");
});
