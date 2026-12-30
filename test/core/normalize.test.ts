import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, foldOrigins, normalize, unfoldPositions } from "../../src/core/normalize.ts";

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

test("fold spells ß out as ss, for matching only", () => {
  assert.equal(fold("Grüße aus der Straße"), "grusse aus der strasse");
  assert.equal(fold("GROẞ"), "gross");
  assert.equal(fold("Müller"), "muller");
  assert.equal(normalize("Straße"), "straße");
});

test("foldOrigins maps positions in the folded text back to the original", () => {
  assert.equal(foldOrigins("Muller"), null);
  assert.equal(foldOrigins(""), null);
  const origins = foldOrigins("Maße");
  assert.deepEqual(origins, [0, 1, 2, 2, 3]);
  assert.deepEqual(unfoldPositions([1, 2, 3], origins), [1, 2]);
  assert.deepEqual(unfoldPositions([1, 2, 3], null), [1, 2, 3]);
});
