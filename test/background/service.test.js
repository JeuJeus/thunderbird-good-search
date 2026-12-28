import { test } from "node:test";
import assert from "node:assert/strict";
import { createIndexService } from "../../src/background/service.js";
import { toRecord } from "../../src/core/record.js";
import { fakeApi, folder, header } from "../fakes/thunderbird.js";
import { fakeStore, fakeSession } from "../fakes/store.js";

const inbox = folder("INBOX");
const work = folder("Work");

const setup = ({
  messages = { INBOX: [header(1, inbox), header(2, inbox)], Work: [header(3, work)] },
  store = fakeStore(),
  session = fakeSession(),
} = {}) => {
  const api = fakeApi({ folders: [inbox, work], messages });
  const service = createIndexService({ api, store, session, log: () => {} });
  service.register();
  return { api, store, service, messages };
};

const indexedIds = (service) =>
  service.index
    .snapshot()
    .entries.map((e) => e.record.id)
    .sort();

test("a new session starts from scratch and crawls every folder", async () => {
  const stale = fakeStore([toRecord(header(99, inbox))], { doneFolders: ["INBOX"] });
  const { service, store } = setup({ store: stale });
  await service.start();
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 2, 3]);
  assert.deepEqual([...store.data.keys()].sort(), [1, 2, 3]);
  assert.deepEqual(store.meta.get("doneFolders"), ["INBOX", "Work"]);
  assert.equal(service.status().state, "ready");
  assert.equal(service.status().messages, 3);
});

test("waking up in the same session loads the store and resumes the crawl", async () => {
  const store = fakeStore([toRecord(header(1, inbox))], { doneFolders: ["INBOX"] });
  const { service, api } = setup({ store, session: fakeSession(true) });
  await service.start();
  assert.deepEqual(indexedIds(service), [1], "loaded before start resolves");
  await service.idle();
  assert.deepEqual(api.listed, ["Work"]);
  assert.deepEqual(indexedIds(service), [1, 3]);
});

test("new, copied, moved, deleted and updated messages are kept in sync", async () => {
  const { service, api, store } = setup();
  await service.start();
  await service.idle();

  await api.messages.onNewMailReceived.fire(
    inbox,
    api.paginate([header(10, inbox), header(11, inbox), header(12, inbox)]),
  );
  assert.deepEqual(indexedIds(service), [1, 10, 11, 12, 2, 3]);

  await api.messages.onCopied.fire(api.paginate([header(1, inbox)]), api.paginate([header(20, work)]));
  await api.messages.onMoved.fire(api.paginate([header(2, inbox)]), api.paginate([header(21, work)]));
  await api.messages.onDeleted.fire(api.paginate([header(3, work), header(10, inbox)]));
  await api.messages.onUpdated.fire(header(11, inbox, { read: false }), { read: false });

  assert.deepEqual(indexedIds(service), [1, 11, 12, 20, 21]);
  assert.equal(service.index.get(11).read, false);
  assert.equal(store.data.get(11).read, false);
  assert.deepEqual([...store.data.keys()].sort(), [1, 11, 12, 20, 21]);
});

test("events that arrive while loading are applied after the load", async () => {
  const store = fakeStore([toRecord(header(1, inbox))], { doneFolders: ["INBOX", "Work"] });
  const { service, api } = setup({ store, session: fakeSession(true) });
  const deleted = api.messages.onDeleted.fire(api.paginate([header(1, inbox)]));
  await service.start();
  await deleted;
  assert.deepEqual(indexedIds(service), []);
});

test("folder changes trigger a full resync that drops vanished messages", async () => {
  const { service, api, messages } = setup();
  await service.start();
  await service.idle();
  messages.INBOX = [header(1, inbox)];
  await api.folders.onRenamed.fire(work, work);
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 3]);
});

test("subscribers hear about indexing progress until ready", async () => {
  const { service } = setup();
  const states = [];
  service.subscribe((status) => states.push(status.state));
  await service.start();
  await service.idle();
  assert.equal(states.at(-1), "ready");
  assert.ok(states.includes("indexing"));
});

test("excluded folders are neither crawled nor fed by live events", async () => {
  let excluded = new Set(["Work"]);
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(3, work)] } });
  const service = createIndexService({
    api,
    store: fakeStore(),
    session: fakeSession(),
    includes: (r) => !excluded.has(r.folder),
    log: () => {},
  });
  service.register();
  await service.start();
  await service.idle();
  assert.deepEqual(api.listed, ["INBOX"]);
  assert.equal(service.status().foldersTotal, 1);
  await api.messages.onNewMailReceived.fire(work, api.paginate([header(9, work)]));
  assert.deepEqual(indexedIds(service), [1]);

  excluded = new Set(["INBOX"]);
  await service.refilter();
  await service.idle();
  assert.deepEqual(indexedIds(service), [3]);
});

test("label adds to every record, and relabel applies a change to all of them", async () => {
  let names = { acc: "Work" };
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox)] } });
  const store = fakeStore();
  const service = createIndexService({
    api,
    store,
    session: fakeSession(),
    label: (r) => ({ ...r, account: names[r.accountId] }),
    log: () => {},
  });
  service.register();
  await service.start();
  await service.idle();
  await api.messages.onNewMailReceived.fire(inbox, api.paginate([header(2, inbox)]));
  assert.deepEqual(
    service.index.snapshot().entries.map((e) => e.record.account),
    ["Work", "Work"],
  );

  names = { acc: "Office" };
  await service.relabel();
  assert.deepEqual(
    service.index.snapshot().entries.map((e) => e.record.account),
    ["Office", "Office"],
  );
  assert.equal(store.data.get(1).account, "Work", "stored records are labeled again on load, not rewritten");
});

test("relabel leaves records whose labels did not change alone", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(2, work)] } });
  let names = { INBOX: "a", Work: "b" };
  const service = createIndexService({
    api,
    store: fakeStore(),
    session: fakeSession(),
    label: (r) => ({ ...r, account: names[r.folder] }),
    log: () => {},
  });
  await service.start();
  await service.idle();
  const before = service.index.snapshot().entries;
  names = { INBOX: "a", Work: "c" };
  await service.relabel();
  const after = service.index.snapshot().entries;
  assert.equal(
    after.find((e) => e.record.id === 1),
    before.find((e) => e.record.id === 1),
  );
  assert.equal(service.index.get(2).account, "c");
});

test("a store that cannot be read is rebuilt instead of blocking every change", async () => {
  const store = fakeStore();
  store.loadAll = async () => {
    throw new Error("broken");
  };
  const { service, api } = setup({ store, session: fakeSession(true) });
  await service.start();
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 2, 3]);
  await api.messages.onDeleted.fire(api.paginate([header(3, work)]));
  assert.deepEqual(indexedIds(service), [1, 2]);
});

test("forget drops messages from the index and the store", async () => {
  const { service, store } = setup();
  await service.start();
  await service.idle();
  await service.forget([2]);
  assert.deepEqual(indexedIds(service), [1, 3]);
  assert.equal(store.data.has(2), false);
});
