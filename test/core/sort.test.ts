import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SORT, nextSort, normalizeSort } from "../../src/core/sort.ts";

test("normalizeSort keeps a known sort and replaces anything else", () => {
  assert.equal(normalizeSort("oldest"), "oldest");
  assert.equal(normalizeSort("sender"), DEFAULT_SORT);
  assert.equal(normalizeSort({ by: "date" }), DEFAULT_SORT);
  assert.equal(normalizeSort(null), DEFAULT_SORT);
  assert.equal(normalizeSort(), DEFAULT_SORT);
});

test("nextSort cycles best match, newest, oldest", () => {
  assert.equal(nextSort("relevance"), "newest");
  assert.equal(nextSort("newest"), "oldest");
  assert.equal(nextSort("oldest"), "relevance");
});
