import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, search, type PreparedEntry, type SearchOptions, type SearchOutcome } from "../../src/core/search.ts";
import { parseQuery } from "../../src/core/query.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import { messageRecord, must } from "../fakes/records.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-01T12:00:00Z");

const rec = (id: number, fields: Partial<MessageRecord> = {}): PreparedEntry =>
  prepare(messageRecord({ id, folder: "INBOX", date: NOW - id * DAY, ...fields }));

const run = (records: readonly PreparedEntry[], q: string, options: SearchOptions = {}): SearchOutcome =>
  search(records, parseQuery(q, NOW), { now: NOW, ...options });
const ids = (result: SearchOutcome): readonly number[] => result.results.map((r) => r.record.id);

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
  const hit = must(run(records, "inv mar ann").results[0]);
  assert.deepEqual(hit.highlights.subject, [0, 1, 2, 8, 9, 10]);
  assert.deepEqual(hit.highlights.author, [0, 1, 2]);
});

test("an empty query has no highlights", () => {
  const hit = must(run([rec(1, { subject: "x" })], "").results[0]);
  assert.deepEqual(hit.highlights, {});
});

test("exposes all matched entries so a refining query can search only those", () => {
  const records = [rec(1, { subject: "invoice" }), rec(2, { subject: "invite" }), rec(3, { subject: "other" })];
  const first = run(records, "inv", { limit: 1 });
  assert.deepEqual(
    first.matched.map((e) => e.record.id),
    [1, 2],
  );
  assert.deepEqual(ids(run(first.matched, "invo")), ids(run(records, "invo")));
});

test("body: terms never match the headers and cannot exclude", () => {
  const records = [rec(1, { subject: "invoice" }), rec(2, { subject: "other" })];
  assert.deepEqual(ids(run(records, "invoice body:invoice")), []);
  assert.deepEqual(ids(run(records, "invoice -body:invoice")), [1]);
});

import { createBodyIndex, tokenize, type BodyIndex, type IndexEntry } from "../../src/core/body-index.ts";

const withBody = (texts: Readonly<Record<string, string>>): BodyIndex => {
  const body = createBodyIndex();
  body.addAll(Object.entries(texts).map(([key, text]): IndexEntry => [key, tokenize(text)]));
  return body;
};

const mid = (id: number, fields: Partial<MessageRecord> = {}): PreparedEntry =>
  rec(id, { headerMessageId: `m${id}`, ...fields });

test("with a body index, free words match the headers or the text", () => {
  const records = [mid(1, { subject: "Your order" }), mid(2, { subject: "Radon news" }), mid(3, { subject: "other" })];
  const body = withBody({ m1: "Your Radon Regard is on its way", m3: "nothing" });
  const result = run(records, "radon regard", { body });
  assert.deepEqual(ids(result), [1]);
  assert.deepEqual(must(result.results[0]).bodyTerms, ["radon", "regard"]);
  assert.deepEqual(must(result.results[0]).highlights, {});
  const mixed = run(records, "order radon", { body });
  assert.deepEqual(ids(mixed), [1]);
  assert.deepEqual(must(mixed.results[0]).bodyTerms, ["radon"]);
  assert.deepEqual(Object.keys(must(mixed.results[0]).highlights), ["subject"]);
});

test("header matches rank above text matches", () => {
  const records = [mid(1, { subject: "misc" }), mid(2, { subject: "radon" })];
  const body = withBody({ m1: "radon" });
  assert.deepEqual(ids(run(records, "radon", { body })), [2, 1]);
});

test("short free words are not looked up in the text", () => {
  const records = [mid(1, { subject: "misc" })];
  assert.deepEqual(ids(run(records, "ra", { body: withBody({ m1: "radon" }) })), []);
});

test("body: terms only match the text, -body: excludes by it", () => {
  const records = [mid(1, { subject: "radon" }), mid(2, { subject: "x" }), mid(3, { subject: "radon" })];
  const body = withBody({ m2: "radon", m3: "spam radon" });
  assert.deepEqual(ids(run(records, "body:radon", { body })), [2, 3]);
  assert.deepEqual(ids(run(records, "radon -body:spam", { body })), [1, 2]);
  assert.deepEqual(ids(run(records, "body:zebra", { body })), []);
});

test("messages without indexed text only match on their headers", () => {
  const records = [mid(1, { subject: "radon" }), mid(2, { subject: "x" })];
  assert.deepEqual(ids(run(records, "radon", { body: withBody({}) })), [1]);
});

test("in: matches the account name, the folder path, or both", () => {
  const records = [rec(1, { account: "Work", folder: "INBOX" }), rec(2, { account: "Home", folder: "INBOX" })];
  assert.deepEqual(ids(run(records, "in:work")), [1]);
  assert.deepEqual(ids(run(records, "in:home/inbox")), [2]);
  assert.deepEqual(ids(run(records, "in:inbox")), [1, 2]);
  assert.deepEqual(ids(run(records, "-in:work")), [2]);
  assert.deepEqual(must(run(records, "in:work").results[0]).highlights.folder, [0, 1, 2, 3]);
});

test("messages in Trash or Junk rank below the rest, but are still found", () => {
  const records = [rec(1, { subject: "invoice", discarded: true }), rec(2, { subject: "invoice" })];
  assert.deepEqual(ids(run(records, "invoice")), [2, 1]);
  assert.deepEqual(ids(run(records, "")), [2, 1]);
  assert.deepEqual(ids(run([must(records[0])], "invoice")), [1]);
});

test("date filters keep messages from a date on, or before it", () => {
  const records = [rec(1), rec(10), rec(40)];
  const at = (days: number): string => new Date(NOW - days * DAY).toISOString().slice(0, 10);
  assert.deepEqual(ids(run(records, `after:${at(20)}`)), [1, 10]);
  assert.deepEqual(ids(run(records, `before:${at(20)}`)), [40]);
  assert.deepEqual(ids(run(records, "older:5d newer:30d")), [10]);
  assert.deepEqual(ids(run(records, "-older:5d")), [1]);
});

test("tag: matches tag names; free words do not", () => {
  const records = [rec(1, { tagNames: ["Important", "To Do"] }), rec(2, { subject: "important" })];
  assert.deepEqual(ids(run(records, "tag:todo")), [1]);
  assert.deepEqual(ids(run(records, "tag:imp")), [1]);
  assert.deepEqual(ids(run(records, "important")), [2]);
  assert.deepEqual(ids(run(records, "-tag:important")), [2]);
  assert.deepEqual(must(run(records, "tag:todo").results[0]).highlights.tags, [11, 12, 14, 15]);
});

test("has:attachment matches messages read with attachments; unknown ones match neither way", () => {
  const records = [mid(1), mid(2), mid(3), mid(4)];
  const body = createBodyIndex();
  body.addAll([
    ["m1", ["a"], ["invoice.pdf"]],
    ["m2", ["b"], []],
    ["m3", ["c"]],
  ]);
  assert.deepEqual(ids(run(records, "has:attachment", { body })), [1]);
  assert.deepEqual(ids(run(records, "-has:attachment", { body })), [2]);
  assert.deepEqual(ids(run(records, "has:attachment")), []);
});

test("* matches any text between the pieces in a header field", () => {
  const records = [
    rec(1, { subject: "Invoice March 2025" }),
    rec(2, { subject: "Invoice March 2024" }),
    rec(3, { author: "Ann <ann@example.com>" }),
    rec(4, { author: "Bob <bob@other.org>" }),
  ];
  assert.deepEqual(ids(run(records, "inv*2025")), [1]);
  assert.deepEqual(ids(run(records, "from:*@example.com")), [3]);
  assert.deepEqual(ids(run(records, "-from:*@example.com from:*.")), [4]);
  assert.deepEqual(must(run(records, "inv*2025").results[0]).highlights.subject, [0, 1, 2, 14, 15, 16, 17]);
});

test("* in the message text works within a word: *gard finds Regard", () => {
  const records = [mid(1, { subject: "hello" }), mid(2, { subject: "hi" })];
  const body = withBody({ m1: "Kind Regards, Ann", m2: "a guard dog" });
  assert.deepEqual(ids(run(records, "*gard", { body })), [1]);
  assert.deepEqual(ids(run(records, "body:re*ds", { body })), [1]);
  assert.deepEqual(ids(run(records, "body:*ar", { body })), [1, 2]);
  assert.deepEqual(must(run(records, "*gard", { body }).results[0]).bodyTerms, ["*gard"]);
});

test("ß and ss find each other, and the highlight covers the original letters", () => {
  const records = [
    rec(1, { subject: "Grüße aus München" }),
    rec(2, { subject: "Viele Grüsse" }),
    rec(3, { subject: "Gras" }),
  ];
  assert.deepEqual(ids(run(records, "grusse")), [1, 2]);
  assert.deepEqual(ids(run(records, "gruße")), [1, 2]);
  assert.deepEqual(ids(run(records, '"grüße aus"')), [1]);
  const [first] = run(records, "grusse").results;
  const subject = must(first).record.subject;
  assert.equal((must(first).highlights.subject ?? []).map((i) => subject.charAt(i)).join(""), "Grüße");
});

test("sorts newest or oldest first, keeping the same matches", () => {
  const records = [rec(2, { subject: "invoice" }), rec(1, { subject: "i never vote" }), rec(3, { subject: "invoice" })];
  assert.deepEqual(ids(run(records, "inv")), [2, 3, 1]);
  const newest = run(records, "inv", { sort: "newest" });
  assert.deepEqual(ids(newest), [1, 2, 3]);
  assert.deepEqual(ids(run(records, "inv", { sort: "oldest" })), [3, 2, 1]);
  assert.equal(newest.total, run(records, "inv").total);
});

test("a sort by date keeps the right results past the limit", () => {
  const records = Array.from({ length: 30 }, (_, i) => rec(i + 1, { subject: `invoice ${String(i)}` }));
  const oldest = run(records, "invoice", { limit: 3, sort: "oldest" });
  assert.deepEqual(ids(oldest), [30, 29, 28]);
  assert.equal(oldest.total, 30);
  assert.equal(oldest.matched.length, 30);
});

test("the results are the same whichever way the index runs", () => {
  const records = Array.from({ length: 30 }, (_, i) => rec(i + 1, { subject: `invoice ${String(i % 7)}` }));
  for (const sort of ["relevance", "newest", "oldest"] as const) {
    const forward = run(records, "invoice 3", { limit: 3, sort });
    const backward = run([...records].reverse(), "invoice 3", { limit: 3, sort });
    assert.deepEqual(ids(backward), ids(forward), sort);
    assert.equal(backward.total, forward.total);
  }
});
