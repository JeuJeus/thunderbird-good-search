import { test } from "node:test";
import assert from "node:assert/strict";
import { statusText } from "../../src/popup/status.ts";
import type { Status } from "../../src/protocol.ts";

const ready: Status = { state: "ready", messages: 1200, foldersDone: 0, foldersTotal: 0 };
const loading: Status = { ...ready, state: "loading", messages: 0 };
const line = (options: Partial<Parameters<typeof statusText>[0]>): string =>
  statusText({ status: null, total: 0, notice: null, hasQuery: false, ...options });

test("the status line shows a notice first, then the index state", () => {
  assert.equal(line({ status: ready, notice: "Gone." }), "Gone.");
  assert.equal(line({ status: null }), "");
  assert.equal(line({ status: loading }), "Loading index…");
});

test("a query adds how many messages it found", () => {
  assert.equal(line({ status: ready, total: 3, hasQuery: true }), "3 found · 1,200 messages");
  assert.equal(line({ status: ready, total: 3, hasQuery: false }), "1,200 messages");
  assert.equal(line({ status: ready, total: 3, approximate: true, hasQuery: true }), "up to 3 found · 1,200 messages");
});

test("indexing shows folders and the progress of reading texts", () => {
  const status: Status = {
    state: "indexing",
    messages: 10,
    foldersDone: 2,
    foldersTotal: 5,
    text: { state: "indexing", done: 4, total: 8 },
  };
  assert.equal(line({ status, total: 1, hasQuery: true }), "1 found · Indexing… 10 messages · text 4/8 (2/5 folders)");
});
