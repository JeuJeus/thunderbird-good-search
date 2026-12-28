import { test } from "node:test";
import assert from "node:assert/strict";
import { crawl, isIndexable, pagesOf } from "../../src/background/indexer.js";
import { fakeApi, folder, header } from "../fakes/thunderbird.js";

const inbox = folder("INBOX");
const work = folder("Work");

test("only real message folders are indexable", () => {
  assert.equal(isIndexable(inbox), true);
  for (const flag of ["isRoot", "isVirtual", "isTag", "isUnified"]) {
    assert.equal(isIndexable(folder("x", { [flag]: true })), false, flag);
  }
});

test("pagesOf follows a paginated message list to the end", async () => {
  const api = fakeApi({ folders: [], messages: {}, pageSize: 2 });
  const list = api.paginate([1, 2, 3, 4, 5].map((id) => header(id, inbox)));
  const pages = [];
  for await (const page of pagesOf(api, list)) pages.push(page.map((m) => m.id));
  assert.deepEqual(pages, [[1, 2], [3, 4], [5]]);
});

test("crawl turns every message of every folder into records, page by page", async () => {
  const api = fakeApi({
    folders: [folder("root", { isRoot: true }), inbox, work],
    messages: { INBOX: [header(1, inbox), header(2, inbox), header(3, inbox)], Work: [header(4, work)] },
  });
  const pages = [];
  const done = [];
  const progress = [];
  await crawl({
    api,
    onPage: async (records) => pages.push(records.map((r) => r.id)),
    onFolderDone: async (id) => done.push(id),
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(pages, [[1, 2], [3], [4]]);
  assert.deepEqual(done, ["INBOX", "Work"]);
  assert.deepEqual(api.listed, ["INBOX", "Work"]);
  assert.deepEqual(progress.at(-1), { foldersDone: 2, foldersTotal: 2 });
});

test("crawl skips folders that are already done", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(2, work)] } });
  const pages = [];
  await crawl({ api, skip: (id) => id === "INBOX", onPage: async (r) => pages.push(r.map((x) => x.id)) });
  assert.deepEqual(pages, [[2]]);
});

test("a failing folder does not stop the crawl", async () => {
  const broken = folder("Broken");
  const api = fakeApi({ folders: [broken, inbox], messages: { INBOX: [header(1, inbox)] } });
  const pages = [];
  const errors = [];
  await crawl({ api, onPage: async (r) => pages.push(r.map((x) => x.id)), onError: (id) => errors.push(id) });
  assert.deepEqual(pages, [[1]]);
  assert.deepEqual(errors, ["Broken"]);
});
