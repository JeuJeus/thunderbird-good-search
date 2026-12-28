import { test } from "node:test";
import assert from "node:assert/strict";
import { statusText } from "../../src/popup/status.js";

const ready = { state: "ready", messages: 1200 };

test("the status line shows a notice first, then the index state", () => {
  assert.equal(statusText({ status: ready, total: 0, notice: "Gone." }), "Gone.");
  assert.equal(statusText({ status: null, total: 0 }), "");
  assert.equal(statusText({ status: { state: "loading", messages: 0 }, total: 0 }), "Loading index…");
});

test("a query adds how many messages it found", () => {
  assert.equal(statusText({ status: ready, total: 3, hasQuery: true }), "3 found · 1,200 messages");
  assert.equal(statusText({ status: ready, total: 3, hasQuery: false }), "1,200 messages");
});

test("indexing shows folders and the progress of reading texts", () => {
  const status = {
    state: "indexing",
    messages: 10,
    foldersDone: 2,
    foldersTotal: 5,
    text: { state: "indexing", done: 4, total: 8 },
  };
  assert.equal(
    statusText({ status, total: 1, hasQuery: true }),
    "1 found · Indexing… 10 messages · text 4/8 (2/5 folders)",
  );
});
