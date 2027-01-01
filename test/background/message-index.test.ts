import { test } from "node:test";
import assert from "node:assert/strict";
import { createMessageIndex, type IndexChange, type MessageIndex } from "../../src/background/message-index.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import { messageRecord, must } from "../fakes/records.ts";
import { recorder } from "../fakes/recorder.ts";

const rec = (id: number, folderId = "f1", subject = `s${id}`): MessageRecord =>
  messageRecord({ id, folderId, subject, date: id });
const idsOf = (index: MessageIndex): readonly number[] =>
  index
    .snapshot()
    .entries.map((e) => e.record.id)
    .sort((a, b) => a - b);

test("upserts, replaces and removes records", () => {
  const index = createMessageIndex();
  index.upsert([rec(1), rec(2)]);
  index.upsert([rec(2, "f1", "changed")]);
  index.remove([1]);
  assert.deepEqual(idsOf(index), [2]);
  assert.equal(must(index.get(2)).subject, "changed");
  assert.equal(index.size(), 1);
});

test("entries are prepared for searching", () => {
  const index = createMessageIndex();
  index.upsert([rec(1, "f1", "Müller")]);
  assert.equal(must(index.snapshot().entries[0]).text.subject, "muller");
});

test("the version changes with every mutation, and only then", () => {
  const index = createMessageIndex();
  const v0 = index.snapshot().version;
  assert.equal(index.snapshot().version, v0);
  index.upsert([rec(1)]);
  const v1 = index.snapshot().version;
  assert.notEqual(v1, v0);
  index.remove([42]);
  assert.equal(index.snapshot().version, v1, "removing nothing is not a change");
  index.remove([1]);
  assert.notEqual(index.snapshot().version, v1);
});

test("snapshots are stable while the index changes", () => {
  const index = createMessageIndex();
  index.upsert([rec(1)]);
  const before = index.snapshot();
  index.upsert([rec(2)]);
  assert.equal(before.entries.length, 1);
});

test("reports each change to subscribers: upserted records and the ids actually removed", () => {
  const index = createMessageIndex();
  const seen = recorder<IndexChange>();
  index.subscribe(seen.add);
  index.upsert([rec(1), rec(2)]);
  index.remove([2, 99]);
  index.remove([99]);
  index.upsert([]);
  assert.deepEqual(
    seen.all().map(({ upserted, removed }) => [upserted.map((r) => r.id), removed]),
    [
      [[1, 2], []],
      [[], [2]],
    ],
  );
});

test("lists the ids of records not seen", () => {
  const index = createMessageIndex();
  index.upsert([rec(1), rec(2), rec(3)]);
  assert.deepEqual(
    [...index.idsExcept(new Set([2]))].sort((a, b) => a - b),
    [1, 3],
  );
});

test("finds the carried-over twins of records, and the carried-over records of a folder", () => {
  const index = createMessageIndex();
  const twin = (id: number, folderId: string, key: string): MessageRecord => ({
    ...rec(id, folderId),
    headerMessageId: key,
  });
  index.upsert([twin(-1, "f1", "a"), twin(-2, "f1", "b"), twin(-3, "f2", "a"), twin(4, "f1", "c")]);
  assert.deepEqual(index.twinsOf([twin(7, "f1", "a")]), [-1], "same folder and Message-ID only");
  assert.deepEqual(index.twinsOf([twin(8, "f1", "c")]), [], "a current record is no twin");
  assert.deepEqual(
    [...index.carriedOverIn("f1")].sort((a, b) => a - b),
    [-2, -1],
  );
  assert.deepEqual([...index.carriedOverFolders()].sort(), ["f1", "f2"]);
  index.remove([-1, -2]);
  assert.deepEqual(index.carriedOverIn("f1"), []);
  assert.deepEqual(index.carriedOverFolders(), ["f2"]);
  index.upsert([twin(-3, "f3", "a")]);
  assert.deepEqual(index.carriedOverFolders(), ["f3"], "a replaced record moves");
});
