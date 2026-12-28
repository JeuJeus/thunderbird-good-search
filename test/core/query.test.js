import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuery } from "../../src/core/query.js";

const term = (value, extra = {}) => ({ field: "any", value, raw: value, exact: false, negate: false, ...extra });

test("splits plain words into fuzzy terms over all fields", () => {
  assert.deepEqual(parseQuery("foo  bar"), { terms: [term("foo"), term("bar")], flags: {} });
});

test("an empty or blank query has no terms", () => {
  assert.deepEqual(parseQuery("   "), { terms: [], flags: {} });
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
  assert.deepEqual(parseQuery("is:weird"), { terms: [term("is:weird")], flags: {} });
});

import { refines } from "../../src/core/query.js";

const r = (next, prev) => refines(parseQuery(next), parseQuery(prev));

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

test("refines handles characters outside the BMP", () => {
  assert.equal(refines(parseQuery("🎉x"), parseQuery("🎉")), true);
});
