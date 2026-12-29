import { test } from "node:test";
import assert from "node:assert/strict";
import { hasPhrase, isCheckablePhrase } from "../../src/core/phrase.ts";
import { normalize } from "../../src/core/normalize.ts";

const has = (text: string, phrase: string): boolean => hasPhrase(normalize(text), normalize(phrase));

test("a phrase matches where its words stand next to each other, in order", () => {
  assert.equal(has("Your Radon Regard ships today", "radon regard"), true);
  assert.equal(has("Regard, your radon", "radon regard"), false, "order");
  assert.equal(has("Radon and Regard", "radon regard"), false, "a word in between");
  assert.equal(has("radon a regard", "radon regard"), false, "a one-letter word in between");
  assert.equal(has("xradon regard, then radon regard", "radon regard"), true, "found after a false start");
  assert.equal(has("xradon regard", "radon regard"), false, "the first word inside another");
});

test("words are separated by anything not a letter or digit, and matched as the body index matches them", () => {
  assert.equal(has("radon,\n  regard", "radon regard"), true, "punctuation and line breaks");
  assert.equal(has("Radon Regards", "radon regard"), true, "the last word as a prefix");
  assert.equal(has("Radon Regard", "radon reg"), true, "while typing the last word");
  assert.equal(has("Radons Regard", "radon regard"), false, "the other words whole");
  assert.equal(has("Ärger über Café", "arger uber"), true, "diacritics");
  assert.equal(has("the inv2025 report", "*2025 report"), true, "wildcards within a word");
});

test("only phrases of two words or more, none left out, are checked", () => {
  assert.equal(isCheckablePhrase("radon"), false);
  assert.equal(isCheckablePhrase("radon regard"), true);
  assert.equal(isCheckablePhrase("radon * regard"), false, "a lone star is left out");
  assert.equal(has("nothing here", "radon"), true);
  assert.equal(has("nothing here", "radon * regard"), true);
});
