import { test } from "node:test";
import assert from "node:assert/strict";
import { crawl, isIndexable, pagesOf, type CrawlProgress } from "../../src/background/indexer.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import { fakeApi, folder, header } from "../fakes/thunderbird.ts";
import { recorder } from "../fakes/recorder.ts";

const inbox = folder("INBOX");
const work = folder("Work");

const ids = (records: readonly MessageRecord[]): readonly number[] => records.map((record) => record.id);

test("only real message folders are indexable", () => {
  assert.equal(isIndexable(inbox), true);
  for (const flag of ["isRoot", "isVirtual", "isTag", "isUnified"]) {
    assert.equal(isIndexable(folder("x", { [flag]: true })), false, flag);
  }
});

test("pagesOf follows a paginated message list to the end", async () => {
  const api = fakeApi({ folders: [], messages: {}, pageSize: 2 });
  const list = api.paginate([1, 2, 3, 4, 5].map((id) => header(id, inbox)));
  const pages = recorder<readonly number[]>();
  for await (const page of pagesOf(api, list)) pages.add(page.map((m) => m.id));
  assert.deepEqual(pages.all(), [[1, 2], [3, 4], [5]]);
});

test("crawl turns every message of every folder into records, page by page", async () => {
  const api = fakeApi({
    folders: [folder("root", { isRoot: true }), inbox, work],
    messages: { INBOX: [header(1, inbox), header(2, inbox), header(3, inbox)], Work: [header(4, work)] },
  });
  const pages = recorder<readonly number[]>();
  const done = recorder<string>();
  const progress = recorder<CrawlProgress>();
  await crawl({
    api,
    onPage: (records) => {
      pages.add(ids(records));
    },
    onFolderDone: done.add,
    onProgress: progress.add,
  });
  assert.deepEqual(pages.all(), [[1, 2], [3], [4]]);
  assert.deepEqual(done.all(), ["INBOX", "Work"]);
  assert.deepEqual(api.listed, ["INBOX", "Work"]);
  assert.deepEqual(progress.all().at(-1), { foldersDone: 2, foldersTotal: 2 });
});

test("crawl skips folders that are already done", async () => {
  const api = fakeApi({ folders: [inbox, work], messages: { INBOX: [header(1, inbox)], Work: [header(2, work)] } });
  const pages = recorder<readonly number[]>();
  await crawl({
    api,
    skip: (id) => id === "INBOX",
    onPage: (records) => {
      pages.add(ids(records));
    },
  });
  assert.deepEqual(pages.all(), [[2]]);
});

test("a failing folder does not stop the crawl", async () => {
  const broken = folder("Broken");
  const api = fakeApi({ folders: [broken, inbox], messages: { INBOX: [header(1, inbox)] } });
  const pages = recorder<readonly number[]>();
  const errors = recorder<string>();
  await crawl({
    api,
    onPage: (records) => {
      pages.add(ids(records));
    },
    onError: errors.add,
  });
  assert.deepEqual(pages.all(), [[1]]);
  assert.deepEqual(errors.all(), ["Broken"]);
});
