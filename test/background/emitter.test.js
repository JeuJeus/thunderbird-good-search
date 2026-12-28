import { test } from "node:test";
import assert from "node:assert/strict";
import { createEmitter } from "../../src/background/emitter.js";

test("emits to every subscriber until it unsubscribes", () => {
  const emitter = createEmitter();
  const seen = [];
  const unsubscribe = emitter.subscribe((v) => seen.push(["a", v]));
  emitter.subscribe((v) => seen.push(["b", v]));
  emitter.emit(1);
  unsubscribe();
  emitter.emit(2);
  assert.deepEqual(seen, [
    ["a", 1],
    ["b", 1],
    ["b", 2],
  ]);
});
