import { test } from "node:test";
import assert from "node:assert/strict";
import { createBodyService } from "../../src/background/body-service.js";
import { createIndexService } from "../../src/background/service.js";
import { search } from "../../src/core/search.js";
import { parseQuery } from "../../src/core/query.js";
import { fakeApi, folder, header } from "../fakes/thunderbird.js";
import { fakeStore, fakeSession } from "../fakes/store.js";

const inbox = folder("INBOX");

const setup = async ({ mail, store = fakeStore(), ...options }) => {
  const api = fakeApi({ folders: [inbox], messages: { INBOX: mail } });
  const headers = createIndexService({ api, store, session: fakeSession(), log: () => {} });
  headers.register();
  const bodies = createBodyService({ api, store, headers, pauseMs: 0, log: () => {}, info: () => {}, ...options });
  await headers.start();
  await headers.idle();
  await bodies.start();
  await bodies.idle();
  return { api, store, headers, bodies };
};

const find = ({ headers, bodies }, q) =>
  search(headers.index.snapshot().entries, parseQuery(q), { body: bodies.index }).results.map((r) => r.record.id);

test("reads the text of every message and makes it searchable", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "Your Radon Regard ships today" }), header(2, inbox, { body: "lunch?" })],
  });
  assert.deepEqual(find(env, "radon regard"), [1]);
  assert.deepEqual([...env.store.bodies.keys()].sort(), ["1@example.com", "2@example.com"]);
  assert.equal(env.store.bodies.get("1@example.com").text, "Your Radon Regard ships today");
  assert.deepEqual(env.bodies.status(), { state: "ready", done: 2, total: 2 });
});

test("reads the newest messages first", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "a" }), header(3, inbox, { body: "c" }), header(2, inbox, { body: "b" })],
    concurrency: 1,
  });
  assert.deepEqual(env.api.textRequests, [3, 2, 1]);
});

test("stored texts are not read again, e.g. after a restart", async () => {
  const store = fakeStore([], {}, [{ key: "1@example.com", tokens: ["radon"], text: "radon", attachments: [] }]);
  const env = await setup({ mail: [header(1, inbox, { body: "changed" }), header(2, inbox, { body: "new" })], store });
  assert.deepEqual(env.api.textRequests, [2]);
  assert.deepEqual(find(env, "radon"), [1]);
});

test("texts stored without attachments are read once more, after the unread ones", async () => {
  const store = fakeStore([], {}, [{ key: "3@example.com", tokens: ["radon"], text: "radon" }]);
  const mail = [
    header(1, inbox, { body: "old" }),
    header(3, inbox, { body: "radon", attachments: ["a.pdf"] }),
    header(2, inbox, { body: "new" }),
  ];
  const env = await setup({ mail, store, concurrency: 1 });
  assert.deepEqual(env.api.textRequests, [2, 1, 3]);
  assert.deepEqual(env.store.bodies.get("3@example.com").attachments, ["a.pdf"]);
  assert.deepEqual(find(env, "has:attachment"), [3]);
});

test("a message whose text cannot be read is skipped for this session", async () => {
  const env = await setup({ mail: [header(1, inbox, { unreadable: true }), header(2, inbox, { body: "radon" })] });
  assert.deepEqual(find(env, "radon"), [2]);
  assert.equal(env.store.bodies.has("1@example.com"), false);
  await env.api.messages.onUpdated.fire(header(2, inbox, { body: "radon", read: false }), { read: false });
  await env.bodies.idle();
  assert.deepEqual(env.api.textRequests.filter((id) => id === 1).length, 1, "not retried");
});

test("new mail is indexed as it arrives", async () => {
  const mail = [header(1, inbox, { body: "x" })];
  const env = await setup({ mail });
  mail.push(header(5, inbox, { body: "bike delivery" }));
  await env.api.messages.onNewMailReceived.fire(inbox, env.api.paginate([mail[1]]));
  await env.bodies.idle();
  assert.deepEqual(find(env, "delivery"), [5]);
});

test("texts of messages that are gone are dropped once the headers are complete", async () => {
  const store = fakeStore([], {}, [{ key: "gone@example.com", tokens: ["old"], text: "old" }]);
  const env = await setup({ mail: [header(1, inbox, { body: "x" })], store });
  assert.equal(env.store.bodies.has("gone@example.com"), false);
  assert.equal(env.bodies.index.has("gone@example.com"), false);
});

test("snippets for the results that matched in the text", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "Hi Anna, your Radon Regard ships" }), header(2, inbox, { subject: "radon" })],
  });
  const { results } = search(env.headers.index.snapshot().entries, parseQuery("radon"), { body: env.bodies.index });
  const snippets = await env.bodies.snippets(results);
  assert.deepEqual([...snippets.keys()], [1]);
  assert.equal(snippets.get(1).text, "Hi Anna, your Radon Regard ships");
});

test("snippet texts are read from the store once, then kept", async () => {
  const env = await setup({ mail: [header(1, inbox, { body: "your Radon Regard ships" })] });
  let reads = 0;
  const getBodyTexts = env.store.getBodyTexts;
  env.store.getBodyTexts = (keys) => {
    reads++;
    return getBodyTexts(keys);
  };
  const resultsFor = (q) =>
    search(env.headers.index.snapshot().entries, parseQuery(q), { body: env.bodies.index }).results;
  await env.bodies.snippets(resultsFor("radon"));
  const snippets = await env.bodies.snippets(resultsFor("radon regard"));
  assert.equal(reads, 1);
  assert.deepEqual(snippets.get(1).positions.length, "radonregard".length);
});

test("stored texts load in batches, reported as loading", async () => {
  const stored = Array.from({ length: 5 }, (_, i) => ({
    key: `${i + 1}@example.com`,
    tokens: [`word${i + 1}`],
    text: "",
  }));
  const seen = [];
  const store = fakeStore([], {}, stored);
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [] } });
  const headers = createIndexService({ api, store, session: fakeSession(), log: () => {} });
  await headers.start();
  const bodies = createBodyService({ api, store, headers, pauseMs: 0, log: () => {}, info: () => {} });
  bodies.subscribe((s) => seen.push(`${s.state}:${s.done}`));
  await bodies.start();
  assert.deepEqual(seen.slice(0, 4), ["loading:0", "loading:2", "loading:4", "loading:5"]);
});

test("a message that never answers is given up on, the rest goes on", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "radon" }), header(2, inbox, { body: "hangs" })],
    extract: (id) => (id === 2 ? new Promise(() => {}) : Promise.resolve({ text: "radon", attachments: [] })),
    readTimeoutMs: 10,
  });
  assert.deepEqual(find(env, "radon"), [1]);
  assert.equal(env.bodies.status().state, "ready");
});

test("texts of excluded folders are not read, and dropped when a folder gets excluded", async () => {
  const work = folder("Work");
  let textless = new Set(["Work"]);
  const api = fakeApi({
    folders: [inbox, work],
    messages: { INBOX: [header(1, inbox, { body: "radon" })], Work: [header(2, work, { body: "radon" })] },
  });
  const store = fakeStore();
  const headers = createIndexService({ api, store, session: fakeSession(), log: () => {} });
  headers.register();
  await headers.start();
  await headers.idle();
  const bodies = createBodyService({
    api,
    store,
    headers,
    readsText: (r) => !textless.has(r.folder),
    pauseMs: 0,
    log: () => {},
    info: () => {},
  });
  await bodies.start();
  await bodies.idle();
  const env = { headers, bodies };
  assert.deepEqual(api.textRequests, [1]);
  assert.deepEqual(find(env, "radon"), [1]);
  assert.deepEqual(bodies.status(), { state: "ready", done: 1, total: 1 });

  textless = new Set(["INBOX"]);
  await bodies.refilter();
  await bodies.idle();
  assert.deepEqual(find(env, "radon"), [2]);
  assert.deepEqual([...store.bodies.keys()], ["2@example.com"]);
});

test("messages with only their headers downloaded are not read", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "radon", headersOnly: true }), header(2, inbox, { body: "radon" })],
  });
  assert.deepEqual(env.api.textRequests, [2]);
  assert.deepEqual(env.bodies.status(), { state: "ready", done: 1, total: 1 });
});

test("the text of encrypted messages is never stored: neither its words nor the text", async () => {
  const env = await setup({
    mail: [header(1, inbox, { encrypted: true, body: "the secret plan" }), header(2, inbox, { body: "lunch plan" })],
  });
  const stored = env.store.bodies.get("1@example.com");
  assert.deepEqual(stored.tokens, []);
  assert.equal(stored.text, "");
  assert.deepEqual(find(env, "secret"), []);
  assert.deepEqual(find(env, "plan"), [2]);
  assert.deepEqual(env.bodies.status(), { state: "ready", done: 2, total: 2 });
});

test("header changes are followed without scanning the header index", async () => {
  const mail = [header(1, inbox, { body: "alpha" }), header(2, inbox, { body: "beta" })];
  const env = await setup({ mail });
  let scans = 0;
  const snapshot = env.headers.index.snapshot;
  env.headers.index.snapshot = () => {
    scans++;
    return snapshot();
  };
  await env.api.messages.onUpdated.fire(header(1, inbox, { body: "alpha", read: false }), { read: false });
  mail.push(header(3, inbox, { body: "gamma" }));
  await env.api.messages.onNewMailReceived.fire(inbox, env.api.paginate([mail[2]]));
  await env.bodies.idle();
  env.headers.index.snapshot = snapshot;
  assert.equal(scans, 0);
  assert.deepEqual(find(env, "gamma"), [3]);
  assert.deepEqual(env.bodies.status(), { state: "ready", done: 3, total: 3 });
});

test("the text of a deleted message is dropped; a moved one keeps its text and is not read again", async () => {
  const work = folder("Work");
  const mail = [header(1, inbox, { body: "alpha" }), header(2, inbox, { body: "beta" })];
  const env = await setup({ mail });
  const reads = env.api.textRequests.length;
  await env.api.messages.onMoved.fire(
    env.api.paginate([header(1, inbox)]),
    env.api.paginate([header(11, work, { headerMessageId: "1@example.com", body: "alpha" })]),
  );
  await env.api.messages.onDeleted.fire(env.api.paginate([header(2, inbox)]));
  await env.bodies.idle();
  assert.equal(env.api.textRequests.length, reads);
  assert.deepEqual([...env.store.bodies.keys()], ["1@example.com"]);
  assert.deepEqual(find(env, "alpha"), [11]);
});

test("a message moved without a new id stays indexed", async () => {
  const env = await setup({ mail: [header(1, inbox, { body: "alpha" })] });
  await env.api.messages.onMoved.fire(env.api.paginate([header(1, inbox)]), env.api.paginate([header(1, inbox)]));
  assert.deepEqual(find(env, "alpha"), [1]);
});

test("if one copy of a Message-ID cannot be read, another copy is", async () => {
  const env = await setup({
    mail: [
      header(1, inbox, { headerMessageId: "same@x", unreadable: true }),
      header(2, inbox, { headerMessageId: "same@x", body: "readable copy" }),
    ],
  });
  assert.equal(env.store.bodies.get("same@x").text, "readable copy");
});
