import { test } from "node:test";
import assert from "node:assert/strict";
import { createIndexService, type IndexService } from "../../src/background/service.ts";
import type { SessionMarker, Store } from "../../src/background/store.ts";
import { cell } from "../../src/core/cell.ts";
import { toRecord } from "../../src/core/record.ts";
import type { IndexState } from "../../src/protocol.ts";
import { fakeApi, folder, header, type FakeMessage } from "../fakes/thunderbird.ts";
import { fakeStore, fakeSession, type FakeStore } from "../fakes/store.ts";
import { must } from "../fakes/records.ts";
import { recorder } from "../fakes/recorder.ts";

const inbox = folder("INBOX");
const work = folder("Work");

const noLog = (): void => undefined;

const setup = <S extends Store = FakeStore>({
  messages = { INBOX: [header(1, inbox), header(2, inbox)], Work: [header(3, work)] },
  store = fakeStore() as Store as S,
  session = fakeSession(),
}: {
  readonly messages?: Readonly<Record<string, readonly FakeMessage[]>>;
  readonly store?: S;
  readonly session?: SessionMarker;
} = {}) => {
  const api = fakeApi({ folders: [inbox, work], messages });
  const service = createIndexService({ api, store, session, log: noLog, info: noLog });
  service.register();
  return { api, store, service };
};

const indexedIds = (service: IndexService): readonly number[] =>
  service.index
    .snapshot()
    .entries.map((e) => e.record.id)
    .sort();

test("a new session lists every folder again and drops mail deleted meanwhile", async () => {
  const stale = fakeStore([toRecord(header(99, inbox))], { doneFolders: ["INBOX"] });
  const { service, store } = setup({ store: stale });
  await service.start();
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 2, 3]);
  assert.deepEqual([...store.data.keys()].sort(), [1, 2, 3]);
  assert.deepEqual([...(store.meta.get("doneFolders") as string[])].sort(), ["INBOX", "Work"]);
  assert.equal(service.status().state, "ready");
  assert.equal(service.status().messages, 3);
});

/** A record stored in an earlier session: message `id`'s Message-ID under another id. */
const earlier = (id: number, inFolder = inbox): ReturnType<typeof toRecord> => ({
  ...toRecord(header(id, inFolder)),
  id: id + 100,
});

const messageIdsOf = (service: IndexService): readonly string[] =>
  service.index
    .snapshot()
    .entries.map((e) => e.record.headerMessageId)
    .sort();

test("a new session searches the stored index at once, under ids of its own", async () => {
  const store = fakeStore([earlier(1), earlier(2), earlier(3, work)], { doneFolders: ["INBOX", "Work"] });
  const { service } = setup({ store });
  await service.start();
  const ids = service.index.snapshot().entries.map((e) => e.record.id);
  assert.equal(ids.length, 3, "searchable before the crawl");
  assert.ok(
    ids.every((id) => id < 0),
    "none of the old ids, which now name other messages",
  );
  assert.deepEqual(messageIdsOf(service), ["1@example.com", "2@example.com", "3@example.com"]);
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 2, 3], "each replaced by its fresh record");
  assert.deepEqual([...store.data.keys()].sort(), [1, 2, 3]);
});

test("carried-over records of folders that are gone go; those of a folder that fails to list stay", async () => {
  const old = folder("Old");
  const store = fakeStore([earlier(1), earlier(5, old), earlier(3, work)]);
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)] } });
  const service = createIndexService({ api, store, session: fakeSession(), log: noLog, info: noLog });
  await service.start();
  await service.idle();
  const kept = service.index.snapshot().entries.map((e) => e.record);
  assert.deepEqual(kept.map((record) => record.headerMessageId).sort(), ["1@example.com", "3@example.com"]);
  assert.ok(must(kept.find((record) => record.folderId === "Work")).id < 0, "Work could not be listed");
});

test("waking up after a restart carries the carried-over records over again", async () => {
  const store = fakeStore([earlier(1), earlier(2)]);
  const first = setup({ store });
  await first.service.start();
  await first.service.idle();
  const again = setup({ store });
  await again.service.start();
  assert.deepEqual(messageIdsOf(again.service), ["1@example.com", "2@example.com", "3@example.com"]);
  await again.service.idle();
  assert.deepEqual(indexedIds(again.service), [1, 2, 3]);
});

test("locate gives the current id of a carried-over record, or drops it if its message is gone", async () => {
  const store = fakeStore([earlier(1), earlier(7)]);
  const { service } = setup({ store });
  await service.start();
  const idOf = (messageId: string): number =>
    must(service.index.snapshot().entries.find((e) => e.record.headerMessageId === messageId)).record.id;
  const carried = idOf("1@example.com");
  const gone = idOf("7@example.com");
  assert.equal(await service.locate(carried), 1);
  assert.equal(service.index.get(carried), undefined, "replaced by the fresh record");
  assert.equal(await service.locate(gone), null);
  assert.equal(service.index.get(gone), undefined);
  assert.equal(await service.locate(2), 2, "a current id stays");
  await service.idle();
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
  assert.equal(must(service.index.get(11)).read, false);
  assert.equal(must(store.data.get(11)).read, false);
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

test("a full resync drops vanished messages", async () => {
  const { service, api } = setup();
  await service.start();
  await service.idle();
  api.replace("INBOX", [header(1, inbox)]);
  await service.refilter();
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 3]);
});

test("a full resync keeps mail that arrives meanwhile and folders that fail to list", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(3, work)] } });
  const resyncing = cell(false);
  const wrapped = {
    ...api,
    messages: {
      ...api.messages,
      list: async (folderId: string) => {
        if (resyncing.get() && folderId === "Work") {
          await api.messages.onNewMailReceived.fire(inbox, api.paginate([header(5, inbox)]));
          throw new Error("Work cannot be listed");
        }
        return api.messages.list(folderId);
      },
    },
  };
  const service = createIndexService({
    api: wrapped,
    store: fakeStore(),
    session: fakeSession(),
    log: noLog,
    info: noLog,
  });
  service.register();
  await service.start();
  await service.idle();
  resyncing.set(true);
  await service.refilter();
  await service.idle();
  assert.deepEqual(indexedIds(service), [1, 3, 5]);
});

const lists = folder("Lists", { path: "/Work/Lists" });

/** INBOX, and Work with Lists inside it, all crawled. */
const withSubfolder = async () => {
  const api = fakeApi({
    folders: [inbox, work, lists],
    messages: { INBOX: [header(1, inbox)], Work: [header(3, work)], Lists: [header(4, lists)] },
  });
  const store = fakeStore();
  const service = createIndexService({ api, store, session: fakeSession(), log: noLog, info: noLog });
  service.register();
  await service.start();
  await service.idle();
  const from = api.listed.length;
  return { api, store, service, listed: () => api.listed.slice(from) };
};

test("a renamed folder and the folders inside it are listed again, the others not", async () => {
  const { api, store, service, listed } = await withSubfolder();
  const job = folder("Job");
  const jobLists = folder("Job/Lists", { path: "/Job/Lists" });
  api.setFolders([inbox, job, jobLists]);
  api.replace("Job", [header(30, job)]);
  api.replace("Job/Lists", [header(40, jobLists)]);
  await api.folders.onRenamed.fire(work, job);
  await service.idle();
  assert.deepEqual([...listed()].sort(), ["Job", "Job/Lists"]);
  assert.deepEqual(indexedIds(service), [1, 30, 40]);
  assert.equal(must(service.index.get(40)).folder, "Job/Lists");
  assert.deepEqual([...store.data.keys()].sort(), [1, 30, 40]);
  assert.deepEqual(store.meta.get("doneFolders"), ["INBOX", "Job", "Job/Lists"]);
});

test("a folder moved with its message ids kept stays indexed, under its new path", async () => {
  const { api, service, listed } = await withSubfolder();
  const moved = folder("INBOX/Lists", { path: "/INBOX/Lists" });
  const kept = header(4, moved);
  api.setFolders([inbox, work, moved]);
  api.replace("INBOX/Lists", [kept]);
  await api.folders.onMoved.fire(lists, moved);
  await service.idle();
  assert.deepEqual(listed(), ["INBOX/Lists"]);
  assert.deepEqual(indexedIds(service), [1, 3, 4]);
  assert.equal(must(service.index.get(4)).folder, "INBOX/Lists");
});

test("a deleted folder drops its messages and those of the folders inside it, listing nothing", async () => {
  const { api, service, listed } = await withSubfolder();
  api.setFolders([inbox]);
  await api.folders.onDeleted.fire(work);
  await service.idle();
  assert.deepEqual(listed(), []);
  assert.deepEqual(indexedIds(service), [1]);
});

test("a created folder is listed on its own", async () => {
  const { api, service, listed } = await withSubfolder();
  const fresh = folder("Fresh");
  api.setFolders([inbox, work, lists, fresh]);
  api.replace("Fresh", [header(9, fresh)]);
  await api.folders.onCreated.fire(fresh);
  await service.idle();
  assert.deepEqual(listed(), ["Fresh"]);
  assert.deepEqual(indexedIds(service), [1, 3, 4, 9]);
});

test("if a renamed folder cannot be listed, a full resync follows", async () => {
  const { api, service, listed } = await withSubfolder();
  api.setFolders([inbox, folder("Gone"), lists]);
  await api.folders.onRenamed.fire(work, folder("Gone"));
  await service.idle();
  assert.deepEqual(listed(), ["Gone", "INBOX", "Gone", "Lists"]);
  // Work is gone, and Gone could not be listed: its message is found again once it can be.
  assert.deepEqual(indexedIds(service), [1, 4]);
  assert.equal(service.status().state, "ready");
});

test("subscribers hear about indexing progress until ready", async () => {
  const { service } = setup();
  const states = recorder<IndexState>();
  service.subscribe((status) => {
    states.add(status.state);
  });
  await service.start();
  await service.idle();
  assert.equal(states.all().at(-1), "ready");
  assert.ok(states.all().includes("indexing"));
});

test("excluded folders are neither crawled nor fed by live events", async () => {
  const excluded = cell<ReadonlySet<string>>(new Set(["Work"]));
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(3, work)] } });
  const service = createIndexService({
    api,
    store: fakeStore(),
    session: fakeSession(),
    includes: (r) => !excluded.get().has(r.folder),
    log: noLog,
    info: noLog,
  });
  service.register();
  await service.start();
  await service.idle();
  assert.deepEqual(api.listed, ["INBOX"]);
  assert.equal(service.status().foldersTotal, 1);
  await api.messages.onNewMailReceived.fire(work, api.paginate([header(9, work)]));
  assert.deepEqual(indexedIds(service), [1]);

  excluded.set(new Set(["INBOX"]));
  await service.refilter();
  await service.idle();
  assert.deepEqual(indexedIds(service), [3]);
});

test("a message moved, with its id, into an excluded folder leaves the index", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [] } });
  const service = createIndexService({
    api,
    store: fakeStore(),
    session: fakeSession(),
    includes: (r) => r.folder !== "Work",
    log: noLog,
    info: noLog,
  });
  service.register();
  await service.start();
  await service.idle();
  await api.messages.onMoved.fire(api.paginate([header(1, inbox)]), api.paginate([header(1, work)]));
  assert.deepEqual(indexedIds(service), []);
});

test("label adds to every record, and relabel applies a change to all of them", async () => {
  const names = cell<Readonly<Record<string, string>>>({ acc: "Work" });
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox)] } });
  const store = fakeStore();
  const service = createIndexService({
    api,
    store,
    session: fakeSession(),
    label: (r) => ({ ...r, account: names.get()[r.accountId ?? ""] ?? "" }),
    log: noLog,
    info: noLog,
  });
  service.register();
  await service.start();
  await service.idle();
  await api.messages.onNewMailReceived.fire(inbox, api.paginate([header(2, inbox)]));
  assert.deepEqual(
    service.index.snapshot().entries.map((e) => e.record.account),
    ["Work", "Work"],
  );

  names.set({ acc: "Office" });
  await service.relabel();
  assert.deepEqual(
    service.index.snapshot().entries.map((e) => e.record.account),
    ["Office", "Office"],
  );
  assert.equal(must(store.data.get(1)).account, "Work", "stored records are labeled again on load, not rewritten");
});

test("relabel leaves records whose labels did not change alone", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(2, work)] } });
  const names = cell<Readonly<Record<string, string>>>({ INBOX: "a", Work: "b" });
  const service = createIndexService({
    api,
    store: fakeStore(),
    session: fakeSession(),
    label: (r) => ({ ...r, account: names.get()[r.folder] ?? "" }),
    log: noLog,
    info: noLog,
  });
  await service.start();
  await service.idle();
  const before = service.index.snapshot().entries;
  names.set({ INBOX: "a", Work: "c" });
  await service.relabel();
  const after = service.index.snapshot().entries;
  assert.equal(
    after.find((e) => e.record.id === 1),
    before.find((e) => e.record.id === 1),
  );
  assert.equal(must(service.index.get(2)).account, "c");
});

test("a store that cannot be read is rebuilt instead of blocking every change", async () => {
  const store: Store = { ...fakeStore(), loadAll: () => Promise.reject(new Error("broken")) };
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
