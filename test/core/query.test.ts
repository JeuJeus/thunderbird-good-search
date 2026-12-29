import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuery, type PlainTerm, type WildcardTerm } from "../../src/core/query.ts";

const wild = (value: string, segments: readonly string[], extra: Partial<PlainTerm> = {}): WildcardTerm => ({
  ...term(value, extra),
  wildcard: true,
  segments,
});

const term = (value: string, extra: Partial<PlainTerm> = {}): PlainTerm => ({
  field: "any",
  value,
  raw: value,
  exact: false,
  negate: false,
  ...extra,
});

test("splits plain words into fuzzy terms over all fields", () => {
  assert.deepEqual(parseQuery("foo  bar"), { terms: [term("foo"), term("bar")], flags: {}, dates: [], has: {} });
});

test("an empty or blank query has no terms", () => {
  assert.deepEqual(parseQuery("   "), { terms: [], flags: {}, dates: [], has: {} });
});

test("normalizes values", () => {
  assert.deepEqual(parseQuery("Müller").terms, [term("muller", { raw: "Müller" })]);
});

test("field prefixes and their aliases", () => {
  assert.deepEqual(parseQuery("from:ann f:bob to:cy t:dee subject:eve s:fay in:inbox folder:work").terms, [
    term("ann", { field: "author" }),
    term("bob", { field: "author" }),
    term("cy", { field: "recipients" }),
    term("dee", { field: "recipients" }),
    term("eve", { field: "subject" }),
    term("fay", { field: "subject" }),
    term("inbox", { field: "folder" }),
    term("work", { field: "folder" }),
  ]);
  assert.deepEqual(parseQuery("body:offer b:Brief").terms, [
    term("offer", { field: "body" }),
    term("brief", { field: "body", raw: "Brief" }),
  ]);
});

test("prefixes are case-insensitive", () => {
  assert.deepEqual(parseQuery("FROM:ann").terms, [term("ann", { field: "author" })]);
  assert.deepEqual(parseQuery("Body:x").terms, [term("x", { field: "body" })]);
});

test("unknown prefixes are matched literally", () => {
  assert.deepEqual(parseQuery("re:hello").terms, [term("re:hello")]);
});

test("a prefix without a value is ignored", () => {
  assert.deepEqual(parseQuery("from: bob").terms, [term("bob")]);
});

test("quoted phrases are exact substring terms", () => {
  assert.deepEqual(parseQuery('"Project X" from:"John Doe"').terms, [
    term("project x", { exact: true, raw: "Project X" }),
    term("john doe", { field: "author", exact: true, raw: "John Doe" }),
  ]);
});

test("an unterminated quote runs to the end", () => {
  assert.deepEqual(parseQuery('"half open').terms, [term("half open", { exact: true })]);
});

test("a leading minus negates a term", () => {
  assert.deepEqual(parseQuery('-spam -from:noreply -"daily digest"').terms, [
    term("spam", { negate: true }),
    term("noreply", { field: "author", negate: true }),
    term("daily digest", { exact: true, negate: true }),
  ]);
});

test("a lone minus is a literal term", () => {
  assert.deepEqual(parseQuery("-").terms, [term("-")]);
});

test("is: flags", () => {
  assert.deepEqual(parseQuery("is:unread is:flagged").flags, { read: false, flagged: true });
  assert.deepEqual(parseQuery("is:read is:starred").flags, { read: true, flagged: true });
  assert.deepEqual(parseQuery("-is:flagged").flags, { flagged: false });
});

test("unknown is: values are matched literally", () => {
  assert.deepEqual(parseQuery("is:weird"), { terms: [term("is:weird")], flags: {}, dates: [], has: {} });
});

import { refines } from "../../src/core/query.ts";

const r = (next: string, prev: string): boolean => refines(parseQuery(next), parseQuery(prev));

test("refines: extending a fuzzy term narrows the result", () => {
  assert.equal(r("invo", "inv"), true);
  assert.equal(r("i-n-v", "inv"), true);
  assert.equal(r("inv march", "inv"), true);
  assert.equal(r("from:annabel", "from:ann"), true);
  assert.equal(r("inv", ""), true);
});

test("refines: changing or dropping a term does not", () => {
  assert.equal(r("in", "inv"), false);
  assert.equal(r("inx", "inv"), false);
  assert.equal(r("march", "inv march"), false);
});

test("refines: terms must keep their field", () => {
  assert.equal(r("from:inv", "inv"), false);
  assert.equal(r("inv", "from:inv"), false);
});

test("refines: an exact term only narrows to an exact term", () => {
  assert.equal(r('"project x"', '"project'), true);
  assert.equal(r('"project x"', "prj"), true);
  assert.equal(r("project", '"project'), false);
});

test("refines: negated terms and flags must be kept unchanged", () => {
  assert.equal(r("-spam x", "-spam"), true);
  assert.equal(r("-spam", "-sp"), false);
  assert.equal(r("is:unread x", "is:unread"), true);
  assert.equal(r("is:unread", "is:un"), false);
  assert.equal(r("is:read", "is:unread"), false);
  assert.equal(r("x", "is:unread"), false);
});

test("refines with message text: text words match by prefix, so only extending a looked-up word narrows", () => {
  const t = (next: string, prev: string): boolean => refines(parseQuery(next), parseQuery(prev), { withText: true });
  assert.equal(t("invo", "inv"), true);
  assert.equal(t("inv march", "inv"), true);
  assert.equal(t("body:invo", "body:inv"), true);
  assert.equal(t("inv", "in"), false); // "in" is too short to be looked up in the text
  assert.equal(t("i-n-v", "inv"), false); // a subsequence, not a prefix
  assert.equal(t("from:annabel", "from:ann"), true); // headers only
});

test("refines handles characters outside the BMP", () => {
  assert.equal(refines(parseQuery("🎉x"), parseQuery("🎉")), true);
});

const NOW = new Date(2026, 5, 15, 10, 30, 45).getTime();
const dates = (q: string) => parseQuery(q, NOW).dates;

test("date filters take a year, a month or a day, in local time", () => {
  assert.deepEqual(dates("after:2025"), [{ op: "after", at: new Date(2025, 0, 1).getTime() }]);
  assert.deepEqual(dates("after:2025-03"), [{ op: "after", at: new Date(2025, 2, 1).getTime() }]);
  assert.deepEqual(dates("before:2025-03-09"), [{ op: "before", at: new Date(2025, 2, 9).getTime() }]);
  assert.deepEqual(dates("before:2025/3/9"), dates("before:2025-03-09"));
});

test("date filters take an age, counted back from the current minute", () => {
  const minute = new Date(2026, 5, 15, 10, 30).getTime();
  assert.deepEqual(dates("older:30d"), [{ op: "before", at: minute - 30 * 86_400_000 }]);
  assert.deepEqual(dates("newer:2w"), [{ op: "after", at: minute - 14 * 86_400_000 }]);
  assert.deepEqual(dates("newer:6m"), [{ op: "after", at: new Date(2025, 11, 15, 10, 30).getTime() }]);
  assert.deepEqual(dates("older:1Y"), [{ op: "before", at: new Date(2025, 5, 15, 10, 30).getTime() }]);
});

test("a negated date filter flips its direction", () => {
  assert.deepEqual(dates("-after:2025"), dates("before:2025"));
  assert.deepEqual(dates("-older:30d"), dates("newer:30d"));
});

test("incomplete or invalid date filters are ignored, not searched for", () => {
  for (const q of ["after:", "after:20", "after:2025-", "after:2025-13", "before:2025-02-30", "older:30", "older:d"]) {
    assert.deepEqual(parseQuery(q, NOW), { terms: [], flags: {}, dates: [], has: {} }, q);
  }
});

test("refines: a stricter date bound narrows, a looser one does not", () => {
  assert.equal(r("after:2025-06 x", "after:2025 x"), true);
  assert.equal(r("after:2024 x", "after:2025 x"), false);
  assert.equal(r("before:2024", "before:2025"), true);
  assert.equal(r("x", "after:2025 x"), false);
  assert.equal(r("after:2025 x", "x"), true);
});

test("tag: searches the tag names", () => {
  assert.deepEqual(parseQuery("tag:work").terms, [term("work", { field: "tags" })]);
});

test("has:attachment and its negation", () => {
  assert.deepEqual(parseQuery("has:attachment").has, { attachment: true });
  assert.deepEqual(parseQuery("-has:Attachments").has, { attachment: false });
  assert.deepEqual(parseQuery("has:att").has, {});
});

test("refines: has: filters must be kept unchanged", () => {
  assert.equal(r("has:attachment xy", "has:attachment x"), true);
  assert.equal(r("xy", "has:attachment x"), false);
  assert.equal(r("-has:attachment x", "has:attachment x"), false);
});

test("* makes a wildcard term with its literal segments; stars alone are dropped", () => {
  assert.deepEqual(parseQuery("inv*2025").terms, [wild("inv*2025", ["inv", "2025"])]);
  assert.deepEqual(parseQuery("from:*@Example.com").terms, [
    wild("*@example.com", ["@example.com"], { field: "author", raw: "*@Example.com" }),
  ]);
  assert.deepEqual(parseQuery("* **").terms, []);
});

test("refines: a wildcard term only narrows when it stays the same", () => {
  assert.equal(r("inv*2025 x", "inv*2025"), true);
  assert.equal(r("inv*2025", "inv*202"), false);
  assert.equal(r("inv*2025", "inv"), false);
});
