import { test } from "node:test";
import assert from "node:assert/strict";
import { createTopK } from "../../src/core/top-k.js";

const desc = (a, b) => b - a;

test("keeps the best k items in order", () => {
  const top = createTopK(3, desc);
  [5, 1, 9, 3, 7, 2].forEach(top.offer);
  assert.deepEqual(top.items(), [9, 7, 5]);
});

test("returns fewer items when fewer were offered", () => {
  const top = createTopK(5, desc);
  [2, 1].forEach(top.offer);
  assert.deepEqual(top.items(), [2, 1]);
});

test("a limit of zero keeps nothing", () => {
  const top = createTopK(0, desc);
  top.offer(1);
  assert.deepEqual(top.items(), []);
});

test("items() returns a copy", () => {
  const top = createTopK(2, desc);
  top.offer(1);
  top.items().push(99);
  assert.deepEqual(top.items(), [1]);
});
