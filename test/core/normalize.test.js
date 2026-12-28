import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize } from "../../src/core/normalize.js";

test("lowercases", () => {
  assert.equal(normalize("HeLLo"), "hello");
});

test("folds diacritics", () => {
  assert.equal(normalize("Müller Café Ångström"), "muller cafe angstrom");
});

test("preserves length so match positions map onto the original", () => {
  for (const s of ["Straße", "İstanbul", "naïve 🎉 emoji", "ﬁle"]) {
    assert.equal(normalize(s).length, s.length, s);
  }
});

test("handles empty and missing input", () => {
  assert.equal(normalize(""), "");
  assert.equal(normalize(undefined), "");
  assert.equal(normalize(null), "");
});
