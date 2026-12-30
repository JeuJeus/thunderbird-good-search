import { test } from "node:test";
import assert from "node:assert/strict";
import { storedWords } from "../../src/background/store.ts";

test("stored words are split, and words stored with ß are folded and kept once", () => {
  assert.deepEqual(storedWords(undefined), []);
  assert.deepEqual(storedWords(""), []);
  assert.deepEqual(storedWords("viele grusse"), ["viele", "grusse"]);
  assert.deepEqual(storedWords("viele gruße strasse straße"), ["viele", "grusse", "strasse"]);
});
