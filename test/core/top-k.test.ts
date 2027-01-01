import { test } from "node:test";
import assert from "node:assert/strict";
import { createTopK } from "../../src/core/top-k.ts";

const desc = (a: number, b: number): number => b - a;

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
  assert.notEqual(top.items(), top.items());
  assert.deepEqual(top.items(), [1]);
});

test("admits says whether an item would be kept, as offer decides", () => {
  const top = createTopK(2, desc);
  assert.equal(top.admits(1), true);
  [5, 3].forEach(top.offer);
  assert.equal(top.admits(4), true);
  assert.equal(top.admits(3), false);
  assert.equal(top.admits(2), false);
  assert.equal(createTopK(0, desc).admits(9), false);
});
