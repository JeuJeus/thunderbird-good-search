import { test } from "node:test";
import assert from "node:assert/strict";
import { createBodyIndex, tokenize, MAX_TOKEN_LENGTH } from "../../src/core/body-index.js";

const docsOf = (index, set) => (set ? index.keys().filter((key) => set[index.docOf(key)]) : []);

const indexOf = (docs) => {
  const index = createBodyIndex();
  index.addAll(Object.entries(docs).map(([key, text]) => [key, tokenize(text)]));
  return index;
};

test("tokenize: distinct normalized words, no single letters or overlong junk", () => {
  assert.deepEqual(tokenize("Radon Regard 9.0, radon! a Müller-Lüdenscheid"), [
    "radon",
    "regard",
    "muller",
    "ludenscheid",
  ]);
  assert.deepEqual(tokenize("x".repeat(MAX_TOKEN_LENGTH + 1) + " ok"), ["ok"]);
  assert.deepEqual(tokenize(""), []);
});

test("words match tokens by prefix, case and accents ignored", () => {
  const index = indexOf({ a: "Your Radon Regard is shipped", b: "radio regards", c: "nothing" });
  assert.deepEqual(docsOf(index, index.match({ value: "rad" })), ["a", "b"]);
  assert.deepEqual(docsOf(index, index.match({ value: "radon" })), ["a"]);
  assert.equal(index.match({ value: "zebra" }), null);
});

test("every word of a term must match", () => {
  const index = indexOf({ a: "Radon Regard", b: "regard radon", c: "radon only" });
  assert.deepEqual(docsOf(index, index.match({ value: "radon reg" })), ["a", "b"]);
});

test("in an exact term all words but the last must be whole", () => {
  const index = indexOf({ a: "radon regard", b: "radonx regard" });
  assert.deepEqual(docsOf(index, index.match({ value: "radon reg", exact: true })), ["a"]);
  assert.deepEqual(docsOf(index, index.match({ value: "radon reg" })), ["a", "b"]);
});

test("replacing and removing documents", () => {
  const index = indexOf({ a: "radon", b: "radon" });
  index.addAll([["a", tokenize("bicycle")]]);
  index.removeAll(["b", "missing"]);
  assert.equal(index.size(), 1);
  assert.equal(index.has("b"), false);
  assert.equal(index.match({ value: "radon" }) && docsOf(index, index.match({ value: "radon" })).length, 0);
  assert.deepEqual(docsOf(index, index.match({ value: "bic" })), ["a"]);
});

test("cached matches are dropped when the index changes", () => {
  const index = indexOf({ a: "radon" });
  const before = index.version();
  assert.deepEqual(docsOf(index, index.match({ value: "rad" })), ["a"]);
  assert.deepEqual(docsOf(index, index.match({ value: "radi" })), []);
  index.addAll([["b", tokenize("radio")]]);
  assert.notEqual(index.version(), before);
  assert.deepEqual(docsOf(index, index.match({ value: "rad" })), ["a", "b"]);
  assert.deepEqual(docsOf(index, index.match({ value: "radi" })), ["b"]);
});

test("compaction after many removals keeps results right", () => {
  const index = createBodyIndex();
  const many = Array.from({ length: 12_000 }, (_, i) => [`k${i}`, ["common", `w${i}`]]);
  index.addAll(many);
  index.removeAll(many.slice(0, 11_000).map(([key]) => key));
  index.addAll([["new", ["common"]]]);
  const set = index.match({ value: "common" });
  assert.equal(docsOf(index, set).length, 1001);
  assert.deepEqual(docsOf(index, index.match({ value: "w11999" })), ["k11999"]);
});
