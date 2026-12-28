import { test } from "node:test";
import assert from "node:assert/strict";
import { createSearchEndpoint } from "../../src/background/endpoint.js";
import { createMessageIndex } from "../../src/background/message-index.js";

const rec = (id, subject) => ({
  id,
  subject,
  author: "Ann",
  recipients: "",
  folder: "INBOX",
  folderId: "f",
  date: id,
  read: true,
  flagged: false,
});

const fakePort = () => {
  const port = { sent: [], onMessage: listeners(), onDisconnect: listeners() };
  port.postMessage = (m) => port.sent.push(m);
  return port;
};
function listeners() {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => fns.forEach((fn) => fn(...a)), fns };
}

const fakeService = (records) => {
  const index = createMessageIndex();
  index.upsert(records);
  const subs = new Set();
  return {
    index,
    state: "ready",
    status() {
      return { state: this.state, messages: index.size(), foldersDone: 1, foldersTotal: 1 };
    },
    subscribe: (fn) => (subs.add(fn), () => subs.delete(fn)),
    subs,
  };
};

test("answers a search with plain results, echoing the sequence number", async () => {
  const service = fakeService([rec(1, "invoice"), rec(2, "other")]);
  const port = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  port.onMessage.fire({ type: "search", query: "inv", seq: 3 });
  await new Promise((r) => setTimeout(r));
  const [reply] = port.sent.filter((m) => m.type === "results");
  assert.equal(reply.seq, 3);
  assert.equal(reply.total, 1);
  assert.deepEqual(reply.results[0].record.id, 1);
  assert.deepEqual(reply.results[0].highlights, { subject: [0, 1, 2] });
  assert.equal(reply.status.state, "ready");
});

test("pushes status updates while connected and stops after disconnect", async () => {
  const service = fakeService([]);
  const port = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  assert.equal(service.subs.size, 1);
  service.state = "indexing";
  [...service.subs][0]();
  assert.equal(port.sent.at(-1).type, "status");
  assert.equal(port.sent.at(-1).status.state, "indexing");
  port.onDisconnect.fire();
  assert.equal(service.subs.size, 0);
});

test("with a body index, results that matched in the text carry a snippet", async () => {
  const { createBodyIndex, tokenize } = await import("../../src/core/body-index.js");
  const service = fakeService([
    { ...rec(1, "order"), headerMessageId: "m1" },
    { ...rec(2, "radon"), headerMessageId: "m2" },
  ]);
  const index = createBodyIndex();
  index.addAll([["m1", tokenize("your radon regard")]]);
  const bodies = {
    index,
    status: () => ({ state: "indexing", done: 1, total: 2 }),
    subscribe: () => () => {},
    snippets: async (results) =>
      new Map(
        results
          .filter((r) => r.bodyTerms.length)
          .map((r) => [r.record.id, { text: "your radon regard", positions: [5] }]),
      ),
  };
  const port = fakePort();
  createSearchEndpoint({ service, bodies, ready: Promise.resolve() }).connect(port);
  port.onMessage.fire({ type: "search", query: "radon", seq: 1 });
  await new Promise((r) => setTimeout(r));
  const reply = port.sent.find((m) => m.type === "results");
  assert.deepEqual(
    reply.results.map((r) => r.record.id),
    [2, 1],
  );
  assert.equal(reply.results[0].snippet, undefined);
  assert.deepEqual(reply.results[1].snippet, { text: "your radon regard", positions: [5] });
  assert.deepEqual(reply.status.text, { state: "indexing", done: 1, total: 2 });
  assert.equal(reply.query, "radon");
});

test("nothing is posted to a port after it disconnects", async () => {
  const service = fakeService([rec(1, "invoice")]);
  const port = fakePort();
  port.postMessage = (m) => {
    if (port.gone) throw new Error("Attempt to postMessage on disconnected port");
    port.sent.push(m);
  };
  createSearchEndpoint({ service, ready: Promise.resolve(), statusThrottleMs: 5 }).connect(port);
  [...service.subs][0]();
  port.onMessage.fire({ type: "search", query: "inv", seq: 1 });
  port.gone = true;
  port.onDisconnect.fire();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(port.sent, []);
});

test("searchRequest replaces malformed values and clamps the limit", async () => {
  const { searchRequest, DEFAULT_LIMIT, MAX_LIMIT, MAX_QUERY_LENGTH } =
    await import("../../src/background/endpoint.js");
  assert.deepEqual(searchRequest({ query: "inv", limit: 10 }), { query: "inv", limit: 10 });
  assert.deepEqual(searchRequest({ query: 42, limit: "10" }), { query: "", limit: DEFAULT_LIMIT });
  assert.equal(searchRequest({ limit: 1e9 }).limit, MAX_LIMIT);
  assert.equal(searchRequest({ limit: -3 }).limit, 1);
  assert.equal(searchRequest({ query: "x".repeat(5000) }).query.length, MAX_QUERY_LENGTH);
});

test("a malformed search is answered instead of crashing the handler", async () => {
  const service = fakeService([rec(1, "invoice")]);
  const port = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  port.onMessage.fire({ type: "search", query: { evil: true }, seq: 1 });
  await new Promise((r) => setTimeout(r));
  assert.equal(port.sent.find((m) => m.type === "results").total, 1);
});

test("answers a suggestion request for the word at the cursor, from the index's values", async () => {
  const service = fakeService([{ ...rec(1, "x"), author: "Ann <ann@example.com>" }]);
  const port = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve() }).connect(port);
  port.onMessage.fire({ type: "suggest", query: "from:an inv", cursor: 7, seq: 4 });
  await new Promise((r) => setTimeout(r));
  const [reply] = port.sent.filter((m) => m.type === "suggestions");
  assert.equal(reply.seq, 4);
  assert.deepEqual([reply.start, reply.end], [0, 7]);
  assert.deepEqual(
    reply.items.map((i) => i.insert),
    ["from:ann@example.com "],
  );
});

test("the suggestion vocabulary follows index changes, rebuilt after answering", async () => {
  const service = fakeService([{ ...rec(1, "x"), author: "Ann <ann@example.com>" }]);
  const port = fakePort();
  createSearchEndpoint({ service, ready: Promise.resolve(), vocabularyRefreshMs: 0 }).connect(port);
  const ask = async (seq) => {
    port.onMessage.fire({ type: "suggest", query: "from:bea", seq });
    await new Promise((r) => setTimeout(r));
    await new Promise((r) => setTimeout(r));
  };
  await ask(1);
  service.index.upsert([{ ...rec(2, "y"), author: "Bea <bea@example.com>" }]);
  await ask(2);
  assert.deepEqual(port.sent.at(-1).items, [], "the old vocabulary answers at once");
  await ask(3);
  assert.deepEqual(
    port.sent.at(-1).items.map((i) => i.insert),
    ["from:bea@example.com "],
  );
});
