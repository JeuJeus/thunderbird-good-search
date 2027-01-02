import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBodyService,
  PDFS_UNREAD,
  TEXT_VERSION,
  type BodyService,
  type BodyServiceOptions,
} from "../../src/background/body-service.ts";
import { createMessageIndex, type MessageIndex } from "../../src/background/message-index.ts";
import { createIndexService, type IndexService } from "../../src/background/service.ts";
import { cell } from "../../src/core/cell.ts";
import { search, type SearchResult } from "../../src/core/search.ts";
import { parseQuery } from "../../src/core/query.ts";
import { toRecord } from "../../src/core/record.ts";
import { tokenize } from "../../src/core/body-index.ts";
import { fakeApi, folder, header, type FakeApi, type FakeMessage } from "../fakes/thunderbird.ts";
import { fakeStore, fakeSession, type FakeStore } from "../fakes/store.ts";
import { fakePdfReader } from "../fakes/pdf.ts";
import { must } from "../fakes/records.ts";
import { recorder } from "../fakes/recorder.ts";

const inbox = folder("INBOX");
const quiet = (): void => undefined;

interface Env {
  readonly api: FakeApi;
  readonly store: FakeStore;
  readonly headers: IndexService;
  readonly bodies: BodyService;
}

const setup = async ({
  mail,
  store = fakeStore(),
  headerIndex = createMessageIndex(),
  onCreated,
  ...options
}: {
  readonly mail: readonly FakeMessage[];
  readonly store?: FakeStore;
  readonly headerIndex?: MessageIndex;
} & Partial<Omit<BodyServiceOptions, "api" | "store" | "headers">> & {
    readonly onCreated?: (bodies: BodyService) => void;
  }): Promise<Env> => {
  const api = fakeApi({ folders: [inbox], messages: { INBOX: mail } });
  const headers = createIndexService({
    api,
    store,
    session: fakeSession(),
    index: headerIndex,
    log: quiet,
    info: quiet,
  });
  headers.register();
  const bodies = createBodyService({
    api,
    store,
    headers,
    pauseMs: 0,
    snapshotDelayMs: 0,
    log: quiet,
    info: quiet,
    ...options,
  });
  onCreated?.(bodies);
  await headers.start();
  await headers.idle();
  await bodies.start();
  await bodies.idle();
  return { api, store, headers, bodies };
};

const resultsFor = ({ headers, bodies }: Pick<Env, "headers" | "bodies">, q: string): readonly SearchResult[] =>
  search(headers.index.snapshot().entries, parseQuery(q), { body: bodies.index }).results;

const find = (env: Pick<Env, "headers" | "bodies">, q: string): readonly number[] =>
  resultsFor(env, q).map((r) => r.record.id);

test("reads the text of every message and makes it searchable", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "Your Radon Regard ships today" }), header(2, inbox, { body: "lunch?" })],
  });
  assert.deepEqual(find(env, "radon regard"), [1]);
  assert.deepEqual([...env.store.bodies.keys()].sort(), ["1@example.com", "2@example.com"]);
  assert.equal(must(env.store.bodies.get("1@example.com")).text, "Your Radon Regard ships today");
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
  assert.deepEqual(must(env.store.bodies.get("3@example.com")).attachments, ["a.pdf"]);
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
  const arrived = header(5, inbox, { body: "bike delivery" });
  const env = await setup({ mail });
  env.api.replace("INBOX", [...mail, arrived]);
  await env.api.messages.onNewMailReceived.fire(inbox, env.api.paginate([arrived]));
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
  const snippets = await env.bodies.snippets(resultsFor(env, "radon"));
  assert.deepEqual([...snippets.keys()], [1]);
  assert.equal(must(snippets.get(1)).text, "Hi Anna, your Radon Regard ships");
});

test("snippet texts are read from the store once, then kept", async () => {
  const base = fakeStore();
  const reads = recorder<readonly string[]>();
  const store: FakeStore = {
    ...base,
    getBodyTexts: (keys) => {
      reads.add(keys);
      return base.getBodyTexts(keys);
    },
  };
  const env = await setup({ mail: [header(1, inbox, { body: "your Radon Regard ships" })], store });
  await env.bodies.snippets(resultsFor(env, "radon"));
  const snippets = await env.bodies.snippets(resultsFor(env, "radon regard"));
  assert.equal(reads.all().length, 1);
  assert.deepEqual(must(snippets.get(1)).positions.length, "radonregard".length);
});

test("stored texts load in batches, reported as loading", async () => {
  const stored = Array.from({ length: 5 }, (_, i) => ({
    key: `${i + 1}@example.com`,
    tokens: [`word${i + 1}`],
    text: "",
  }));
  const seen = recorder<string>();
  const store = fakeStore([], {}, stored);
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [] } });
  const headers = createIndexService({ api, store, session: fakeSession(), log: quiet });
  await headers.start();
  const bodies = createBodyService({ api, store, headers, pauseMs: 0, snapshotDelayMs: 0, log: quiet, info: quiet });
  bodies.subscribe((s) => {
    seen.add(`${s.state}:${s.done}`);
  });
  await bodies.start();
  assert.deepEqual(seen.all().slice(0, 4), ["loading:0", "loading:2", "loading:4", "loading:5"]);
});

test("a message that never answers is given up on, the rest goes on", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "radon" }), header(2, inbox, { body: "hangs" })],
    extract: (id) =>
      id === 2 ? new Promise<never>(() => undefined) : Promise.resolve({ text: "radon", attachments: [], files: [] }),
    readTimeoutMs: 10,
  });
  assert.deepEqual(find(env, "radon"), [1]);
  assert.equal(env.bodies.status().state, "ready");
});

test("texts of excluded folders are not read, and dropped when a folder gets excluded", async () => {
  const work = folder("Work");
  const textless = cell<ReadonlySet<string>>(new Set(["Work"]));
  const api = fakeApi({
    folders: [inbox, work],
    messages: { INBOX: [header(1, inbox, { body: "radon" })], Work: [header(2, work, { body: "radon" })] },
  });
  const store = fakeStore();
  const headers = createIndexService({ api, store, session: fakeSession(), log: quiet });
  headers.register();
  await headers.start();
  await headers.idle();
  const bodies = createBodyService({
    api,
    store,
    headers,
    readsText: (r) => !textless.get().has(r.folder),
    pauseMs: 0,
    snapshotDelayMs: 0,
    log: quiet,
    info: quiet,
  });
  await bodies.start();
  await bodies.idle();
  const env = { headers, bodies };
  assert.deepEqual(api.textRequests, [1]);
  assert.deepEqual(find(env, "radon"), [1]);
  assert.deepEqual(bodies.status(), { state: "ready", done: 1, total: 1 });

  textless.set(new Set(["INBOX"]));
  await bodies.refilter();
  await bodies.idle();
  assert.deepEqual(find(env, "radon"), [2]);
  assert.deepEqual([...store.bodies.keys()], ["2@example.com"]);
});

test("turning Text off stops the reading already under way", async () => {
  const textOff = cell(false);
  const holder = cell<BodyService | null>(null);
  const read = recorder<number>();
  const env = await setup({
    mail: [1, 2, 3, 4].map((id) => header(id, inbox, { body: "radon" })),
    batchSize: 1,
    concurrency: 1,
    readsText: () => !textOff.get(),
    extract: (id) => {
      read.add(id);
      textOff.set(true);
      void holder.get()?.refilter();
      return Promise.resolve({ text: "radon", attachments: [], files: [] });
    },
    onCreated: (bodies) => {
      holder.set(bodies);
    },
  });
  await env.bodies.idle();
  assert.deepEqual(read.all(), [4]);
  assert.deepEqual([...env.store.bodies.keys()], []);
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
  const stored = must(env.store.bodies.get("1@example.com"));
  assert.deepEqual(stored.tokens, []);
  assert.equal(stored.text, "");
  assert.deepEqual(find(env, "secret"), []);
  assert.deepEqual(find(env, "plan"), [2]);
  assert.deepEqual(env.bodies.status(), { state: "ready", done: 2, total: 2 });
});

test("header changes are followed without scanning the header index", async () => {
  const mail = [header(1, inbox, { body: "alpha" }), header(2, inbox, { body: "beta" })];
  const arrived = header(3, inbox, { body: "gamma" });
  // Counts the snapshots taken while `counting` is on.
  const inner = createMessageIndex();
  const counting = cell(false);
  const scans = recorder<number>();
  const headerIndex: MessageIndex = {
    ...inner,
    snapshot: () => {
      if (counting.get()) scans.add(1);
      return inner.snapshot();
    },
  };
  const env = await setup({ mail, headerIndex });
  counting.set(true);
  await env.api.messages.onUpdated.fire(header(1, inbox, { body: "alpha", read: false }), { read: false });
  env.api.replace("INBOX", [...mail, arrived]);
  await env.api.messages.onNewMailReceived.fire(inbox, env.api.paginate([arrived]));
  await env.bodies.idle();
  counting.set(false);
  assert.equal(scans.all().length, 0);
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
  assert.equal(must(env.store.bodies.get("same@x")).text, "readable copy");
});

test("a renamed folder keeps the texts of its messages, under new ids, without reading them again", async () => {
  const env = await setup({ mail: [header(1, inbox, { body: "radon" })] });
  const renamed = folder("Renamed");
  const requests = env.api.textRequests.length;
  env.api.setFolders([renamed]);
  env.api.replace("Renamed", [header(7, renamed, { headerMessageId: "1@example.com", body: "radon" })]);
  await env.api.folders.onRenamed.fire(inbox, renamed);
  await env.headers.idle();
  await env.bodies.idle();
  assert.deepEqual(find(env, "radon"), [7]);
  assert.equal(env.api.textRequests.length, requests);
  assert.deepEqual([...env.store.bodies.keys()], ["1@example.com"]);
});

test("phraseMisses finds the results whose text has the words of a phrase, but apart", async () => {
  const env = await setup({
    mail: [header(1, inbox, { body: "Your Radon, Regard ships" }), header(2, inbox, { body: "regard the radon" })],
  });
  const results = resultsFor(env, '"radon regard"');
  assert.deepEqual(
    results.map((r) => [r.record.id, r.bodyPhrases]),
    [
      [2, ["radon regard"]],
      [1, ["radon regard"]],
    ],
  );
  assert.deepEqual([...(await env.bodies.phraseMisses(results))], [2]);
  assert.deepEqual([...(await env.bodies.phraseMisses(resultsFor(env, "radon regard")))], [], "no phrase, no check");
});

const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 5);
  });

/** A store whose stored words count how often they are loaded. */
const countingStore = (store: FakeStore) => {
  const loads = recorder<number>();
  const counted: FakeStore = {
    ...store,
    loadBodyTokens: (batchSize) => {
      loads.add(1);
      return store.loadBodyTokens(batchSize);
    },
  };
  return { store: counted, loads: () => loads.all().length };
};

test("once reading stops, the text index is stored, and the next start loads it instead of rebuilding", async () => {
  const mail = [header(1, inbox, { body: "Your Radon Regard" }), header(2, inbox, { body: "budget" })];
  const first = await setup({ mail });
  await tick();
  assert.notEqual(first.store.snapshot(), undefined);

  const { store, loads } = countingStore(first.store);
  const again = await setup({ mail, store });
  assert.equal(loads(), 0, "the stored words were not loaded");
  assert.deepEqual(again.api.textRequests, [], "nothing read again");
  assert.deepEqual(find(again, "radon regard"), [1]);
  assert.deepEqual(find(again, "budg"), [2]);
  await tick();
  assert.equal(store.snapshotsSaved(), first.store.snapshotsSaved(), "unchanged: not stored again");
});

test("a text written after the snapshot deletes it, so the next start rebuilds from the stored words", async () => {
  const first = await setup({ mail: [header(1, inbox, { body: "radon" })] });
  await tick();
  await first.store.putBodies([
    { key: "9@example.com", tokens: ["zebra"], text: "zebra", files: [], attachments: [], version: TEXT_VERSION },
  ]);
  assert.equal(first.store.snapshot(), undefined);

  const { store, loads } = countingStore(first.store);
  const again = await setup({ mail: [header(1, inbox, { body: "radon" })], store });
  assert.equal(loads(), 1);
  assert.deepEqual(find(again, "radon"), [1]);
  await tick();
  assert.notEqual(store.snapshot(), undefined, "stored anew");
});

test("a stored snapshot that is no valid one is ignored, and the index rebuilt", async () => {
  const store = fakeStore([], {}, [{ key: "1@example.com", tokens: ["radon"], text: "radon", attachments: [] }], {
    format: 1,
    keys: ["1@example.com"],
  });
  const env = await setup({ mail: [header(1, inbox, { body: "radon" })], store });
  assert.deepEqual(find(env, "radon"), [1]);
  assert.deepEqual(env.api.textRequests, []);
});

test("storedText gives the stored text of a Message-ID, and says when only its start is stored", async () => {
  const long = "radon ".repeat(5000);
  const env = await setup({ mail: [header(1, inbox, { body: "short one" }), header(2, inbox, { body: long })] });
  assert.deepEqual(await env.bodies.storedText("1@example.com"), { text: "short one", truncated: false });
  const cut = must(await env.bodies.storedText("2@example.com"));
  assert.equal(cut.truncated, true);
  assert.equal(cut.text.length, 20_000);
  assert.equal(await env.bodies.storedText("nope@example.com"), null);
});

test("a carried-over record's text is read only once its fresh record arrives", async () => {
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox, { body: "radon" })] } });
  const index = createMessageIndex();
  const headers = {
    index,
    status: () => ({ state: "ready" as const, messages: index.size(), foldersDone: 1, foldersTotal: 1 }),
    subscribe: () => () => undefined,
  };
  index.upsert([{ ...toRecord(header(1, inbox)), id: -1 }]);
  const bodies = createBodyService({
    api,
    store: fakeStore(),
    headers,
    pauseMs: 0,
    snapshotDelayMs: 0,
    log: quiet,
    info: quiet,
  });
  await bodies.start();
  await bodies.idle();
  assert.deepEqual(api.textRequests, [], "its id names no message");
  index.upsert([toRecord(header(1, inbox))]);
  index.remove([-1]);
  await bodies.refilter();
  await bodies.idle();
  assert.deepEqual(api.textRequests, [1]);
});

const withPdf = (extra: Partial<FakeMessage> = {}): FakeMessage =>
  header(1, inbox, {
    body: "Hi Anna, see the attached offer",
    attachments: ["offer.pdf"],
    files: { "offer.pdf": "Quote for the Radon Regard, delivered in March" },
    ...extra,
  });

test("the text of PDF attachments is found, and its snippet names the file", async () => {
  const env = await setup({ mail: [withPdf(), header(2, inbox, { body: "radon alone" })], pdf: fakePdfReader() });
  assert.deepEqual(find(env, "regard march"), [1]);
  const snippets = await env.bodies.snippets(resultsFor(env, "radon"));
  assert.deepEqual(must(snippets.get(1)), {
    text: "Quote for the Radon Regard, delivered in March",
    positions: [14, 15, 16, 17, 18],
    file: "offer.pdf",
  });
  assert.equal(must(snippets.get(2)).file, undefined, "a match in the message text is shown from there");
  const own = await env.bodies.snippets(resultsFor(env, "attached radon"));
  assert.equal(must(own.get(1)).file, undefined, "the message text comes first");
});

test("a phrase is found within one text, the message's or an attachment's", async () => {
  const env = await setup({ mail: [withPdf()], pdf: fakePdfReader() });
  const misses = (q: string) => env.bodies.phraseMisses(resultsFor(env, q));
  assert.deepEqual([...(await misses('"radon regard"'))], []);
  assert.deepEqual([...(await misses('"offer quote"'))], [1], "the words are in two texts");
});

test("storedText shows the texts of the attachments after the message's", async () => {
  const env = await setup({ mail: [withPdf()], pdf: fakePdfReader() });
  assert.deepEqual(await env.bodies.storedText("1@example.com"), {
    text: "Hi Anna, see the attached offer\n\n📎 offer.pdf\nQuote for the Radon Regard, delivered in March",
    truncated: false,
  });
});

test("without a PDF reader the attachments are not read", async () => {
  const env = await setup({ mail: [withPdf()] });
  assert.deepEqual(env.api.fileRequests, []);
  assert.deepEqual(find(env, "regard"), []);
  assert.deepEqual(find(env, "offer"), [1]);
});

test("texts stored before PDFs were read are read again if a PDF is attached, the others not", async () => {
  const store = fakeStore([], {}, [
    { key: "1@example.com", tokens: tokenize("see the attached offer"), text: "old", attachments: ["offer.pdf"] },
    { key: "2@example.com", tokens: ["photo"], text: "photo", attachments: ["photo.jpg"] },
    {
      key: "3@example.com",
      tokens: ["done"],
      text: "done",
      attachments: ["done.pdf"],
      version: TEXT_VERSION,
    },
  ]);
  const mail = [
    withPdf(),
    header(2, inbox, { body: "photo", attachments: ["photo.jpg"] }),
    header(3, inbox, { body: "done", attachments: ["done.pdf"], files: { "done.pdf": "zebra" } }),
  ];
  const env = await setup({ mail, store, pdf: fakePdfReader() });
  assert.deepEqual(env.api.textRequests, [1]);
  assert.deepEqual(find(env, "regard"), [1]);
  assert.equal(must(env.store.bodies.get("1@example.com")).version, TEXT_VERSION);

  // Read again, it is not stale any more, also in the stored snapshot.
  await tick();
  const again = await setup({ mail, store: env.store, pdf: fakePdfReader() });
  assert.deepEqual(again.api.textRequests, []);
  assert.deepEqual(find(again, "regard"), [1]);
});

test("if a PDF cannot be read now, the message text is stored, and read again next session", async () => {
  const broken = { text: () => Promise.reject(new Error("the PDF worker failed")) };
  const env = await setup({ mail: [withPdf(), header(2, inbox, { body: "plain" })], pdf: broken });
  assert.deepEqual(find(env, "anna attached"), [1], "the message's own text is searchable");
  assert.equal(must(env.store.bodies.get("1@example.com")).version, PDFS_UNREAD);
  assert.deepEqual(
    env.api.textRequests.filter((id) => id === 1),
    [1],
    "not read again this session",
  );
  await tick();
  const again = await setup({ mail: [withPdf()], store: env.store, pdf: fakePdfReader() });
  assert.deepEqual(again.api.textRequests, [1]);
  assert.deepEqual(find(again, "regard"), [1]);
  assert.equal(must(again.store.bodies.get("1@example.com")).version, TEXT_VERSION);
});

test("a PDF that cannot be downloaded leaves the message to be read again, its text found meanwhile", async () => {
  const mail = [withPdf({ attachments: ["gone.pdf"], files: {} })];
  const env = await setup({ mail, pdf: fakePdfReader() });
  const api = {
    ...env.api,
    messages: { ...env.api.messages, getAttachmentFile: () => Promise.reject(new Error("detached")) },
  };
  const bodies = createBodyService({
    api,
    store: fakeStore(),
    headers: env.headers,
    pdf: fakePdfReader(),
    pauseMs: 0,
    log: quiet,
    info: quiet,
  });
  await bodies.start();
  await bodies.idle();
  assert.deepEqual(find({ headers: env.headers, bodies }, "attached"), [1]);
  assert.equal(bodies.index.isStale("1@example.com"), true);
});
