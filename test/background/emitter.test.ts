import { test } from "node:test";
import assert from "node:assert/strict";
import { createEmitter } from "../../src/background/emitter.ts";
import { recorder } from "../fakes/recorder.ts";

test("emits to every subscriber until it unsubscribes", () => {
  const emitter = createEmitter<number>();
  const seen = recorder<readonly [string, number]>();
  const unsubscribe = emitter.subscribe((v) => {
    seen.add(["a", v]);
  });
  emitter.subscribe((v) => {
    seen.add(["b", v]);
  });
  emitter.emit(1);
  unsubscribe();
  emitter.emit(2);
  assert.deepEqual(seen.all(), [
    ["a", 1],
    ["b", 1],
    ["b", 2],
  ]);
});
