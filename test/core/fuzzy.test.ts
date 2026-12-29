import { test } from "node:test";
import assert from "node:assert/strict";
import { fuzzyMatch } from "../../src/core/fuzzy.ts";
import { must } from "../fakes/records.ts";
import { cell } from "../../src/core/cell.ts";

const score = (p: string, t: string): number => fuzzyMatch(p, t)?.score ?? -Infinity;

test("returns null when the pattern is not a subsequence", () => {
  assert.equal(fuzzyMatch("xyz", "invoice"), null);
  assert.equal(fuzzyMatch("ab", "ba"), null);
  assert.equal(fuzzyMatch("long pattern", "short"), null);
});

test("an empty pattern matches everything with zero score", () => {
  assert.deepEqual(fuzzyMatch("", "anything"), { score: 0, positions: [] });
});

test("reports the matched positions", () => {
  assert.deepEqual(must(fuzzyMatch("ivc", "invoice")).positions, [0, 2, 5]);
});

test("picks the tightest occurrence", () => {
  assert.deepEqual(must(fuzzyMatch("abc", "a_xxxxx_abc")).positions, [8, 9, 10]);
});

test("prefers a word-boundary substring over an earlier mid-word one", () => {
  assert.deepEqual(must(fuzzyMatch("port", "support portal")).positions, [8, 9, 10, 11]);
});

test("consecutive characters beat scattered ones", () => {
  assert.ok(score("inv", "invoice") > score("inv", "i never vote"));
});

test("word-boundary matches beat mid-word matches", () => {
  assert.ok(score("jd", "john doe") > score("jd", "jaded"));
});

test("a match at the very start beats one later in the text", () => {
  assert.ok(score("inv", "invoice march") > score("inv", "march invoice"));
});

test("fewer gaps score higher", () => {
  assert.ok(score("ac", "abc") > score("ac", "abbbbbbc"));
});

import { exactMatch } from "../../src/core/fuzzy.ts";

test("exactMatch requires a contiguous substring", () => {
  assert.equal(exactMatch("in v", "invoice"), null);
  assert.deepEqual(must(exactMatch("voice", "invoice")).positions, [2, 3, 4, 5, 6]);
});

test("exactMatch prefers an occurrence on a word boundary", () => {
  assert.deepEqual(must(exactMatch("port", "support portal")).positions, [8, 9, 10, 11]);
});

test("exactMatch scores like the equivalent fuzzy match", () => {
  assert.equal(must(exactMatch("port", "support portal")).score, must(fuzzyMatch("port", "support portal")).score);
});

import { fuzzyScore, exactScore, wildcardScore, maxScore, NO_MATCH } from "../../src/core/fuzzy.ts";

test("the score-only variants agree with the full matchers", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["ivc", "invoice"],
    ["port", "support portal"],
    ["jd", "john doe"],
    ["xyz", "invoice"],
    ["", "x"],
    ["abc", "a_xxxxx_abc"],
  ];
  for (const [p, t] of cases) {
    assert.equal(fuzzyScore(p, t), fuzzyMatch(p, t)?.score ?? NO_MATCH, `fuzzy ${p} / ${t}`);
    assert.equal(exactScore(p, t), exactMatch(p, t)?.score ?? NO_MATCH, `exact ${p} / ${t}`);
  }
});

test("wildcardMatch finds the segments in order, preferring a word start for the first", async () => {
  const { wildcardMatch, wildcardScore, NO_MATCH } = await import("../../src/core/fuzzy.ts");
  assert.deepEqual(must(wildcardMatch(["inv", "2025"], "invoice march 2025")).positions, [0, 1, 2, 14, 15, 16, 17]);
  assert.deepEqual(
    must(wildcardMatch(["@example.com"], "ann <ann@example.com>")).positions,
    [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
  );
  assert.deepEqual(must(wildcardMatch(["ar"], "bar art")).positions, [4, 5]);
  assert.deepEqual(must(wildcardMatch(["ar", "x"], "art bar x")).positions, [0, 1, 8]);
  assert.equal(wildcardMatch(["2025", "inv"], "invoice 2025"), null);
  assert.equal(wildcardScore(["zz"], "invoice"), NO_MATCH);
});

test("maxScore bounds every fuzzy, exact and wildcard score of the pattern", () => {
  const alphabet = "ab -.c";
  const seed = cell(11);
  const rand = (below: number): number => {
    seed.update((value) => (value * 16807) % 2147483647);
    return seed.get() % below;
  };
  const word = (length: number): string =>
    Array.from({ length }, () => alphabet.charAt(rand(alphabet.length))).join("");
  for (let i = 0; i < 5000; i++) {
    const pattern = word(1 + rand(5));
    const text = word(rand(30));
    const bound = maxScore(pattern);
    assert.ok(fuzzyScore(pattern, text) <= bound, `fuzzy ${pattern} in ${text}`);
    assert.ok(exactScore(pattern, text) <= bound, `exact ${pattern} in ${text}`);
    const segments = [pattern.slice(0, 2), pattern.slice(2)].filter(Boolean);
    assert.ok(wildcardScore(segments, text) <= maxScore(segments.join("")), `wildcard ${pattern} in ${text}`);
  }
  assert.equal(fuzzyScore("ab", "ab"), maxScore("ab"), "reached by a match at the start");
});
