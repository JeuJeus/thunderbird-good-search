import { test } from "node:test";
import assert from "node:assert/strict";
import { createSearchEndpoint } from "../../src/background/endpoint.js";
import { createMessageIndex } from "../../src/background/message-index.js";

const rec = (id, subject) => ({ id, subject, author: "Ann", recipients: "", folder: "INBOX", folderId: "f", date: id, read: true, flagged: false });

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
    status: () => ({ state: "ready", messages: index.size(), foldersDone: 1, foldersTotal: 1 }),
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
  [...service.subs][0]({ state: "indexing" });
  assert.deepEqual(port.sent.at(-1), { type: "status", status: { state: "indexing" } });
  port.onDisconnect.fire();
  assert.equal(service.subs.size, 0);
});
