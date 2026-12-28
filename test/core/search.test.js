import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, search } from "../../src/core/search.js";
import { parseQuery } from "../../src/core/query.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-01T12:00:00Z");

const rec = (id, fields = {}) =>
  prepare({
    id,
    subject: "",
    author: "",
    recipients: "",
    folder: "INBOX",
    date: NOW - id * DAY,
    read: true,
    flagged: false,
    ...fields,
  });

const run = (records, q, options = {}) => search(records, parseQuery(q), { now: NOW, ...options });
const ids = (result) => result.results.map((r) => r.record.id);

test("an empty query lists the newest messages first", () => {
  const records = [rec(3), rec(1), rec(2)];
  assert.deepEqual(ids(run(records, "")), [1, 2, 3]);
});

test("limits the number of results but reports the total", () => {
  const records = [rec(1), rec(2), rec(3)];
  const result = run(records, "", { limit: 2 });
  assert.deepEqual(ids(result), [1, 2]);
  assert.equal(result.total, 3);
});

test("every term has to match", () => {
  const records = [rec(1, { subject: "invoice march" }), rec(2, { subject: "invoice april" })];
  assert.deepEqual(ids(run(records, "invoice april")), [2]);
});

test("terms may match in different fields", () => {
  const records = [rec(1, { subject: "invoice", author: "Ann" }), rec(2, { subject: "invoice", author: "Bob" })];
  assert.deepEqual(ids(run(records, "bob invoice")), [2]);
});

test("a field prefix restricts the term to that field", () => {
  const records = [rec(1, { subject: "from ann", author: "Bob" }), rec(2, { author: "Ann" })];
  assert.deepEqual(ids(run(records, "from:ann")), [2]);
});

test("better matches rank higher than more recent ones", () => {
  const records = [rec(1, { subject: "i never vote" }), rec(2, { subject: "invoice" })];
  assert.deepEqual(ids(run(records, "inv")), [2, 1]);
});

test("recency breaks ties between equal matches", () => {
  const records = [rec(5, { subject: "invoice" }), rec(1, { subject: "invoice" })];
  assert.deepEqual(ids(run(records, "invoice")), [1, 5]);
});

test("subject matches outrank folder matches", () => {
  const records = [rec(1, { folder: "Work" }), rec(2, { subject: "work" })];
  assert.deepEqual(ids(run(records, "work")), [2, 1]);
});

test("negated terms exclude substring matches only", () => {
  const records = [
    rec(1, { subject: "daily digest" }),
    rec(2, { subject: "dinner" }),
    rec(3, { subject: "d i g e s t scattered" }),
  ];
  assert.deepEqual(ids(run(records, "-digest")), [2, 3]);
});

test("quoted terms need an exact substring", () => {
  const records = [rec(1, { subject: "project x kickoff" }), rec(2, { subject: "projects export" })];
  assert.deepEqual(ids(run(records, '"project x"')), [1]);
});

test("is: flags filter", () => {
  const records = [rec(1, { read: false }), rec(2, { flagged: true }), rec(3, { read: false, flagged: true })];
  assert.deepEqual(ids(run(records, "is:unread")), [1, 3]);
  assert.deepEqual(ids(run(records, "is:unread is:flagged")), [3]);
});

test("matching is case- and diacritic-insensitive", () => {
  const records = [rec(1, { author: "Jürgen Müller" })];
  assert.deepEqual(ids(run(records, "MULLER")), [1]);
});

test("reports highlight positions per field, merged across terms", () => {
  const records = [rec(1, { subject: "invoice march", author: "Ann" })];
  const [hit] = run(records, "inv mar ann").results;
  assert.deepEqual(hit.highlights.subject, [0, 1, 2, 8, 9, 10]);
  assert.deepEqual(hit.highlights.author, [0, 1, 2]);
});

test("an empty query has no highlights", () => {
  const [hit] = run([rec(1, { subject: "x" })], "").results;
  assert.deepEqual(hit.highlights, {});
});

test("exposes all matched entries so a refining query can search only those", () => {
  const records = [rec(1, { subject: "invoice" }), rec(2, { subject: "invite" }), rec(3, { subject: "other" })];
  const first = run(records, "inv", { limit: 1 });
  assert.deepEqual(first.matched.map((e) => e.record.id), [1, 2]);
  assert.deepEqual(ids(run(first.matched, "invo")), ids(run(records, "invo")));
});
