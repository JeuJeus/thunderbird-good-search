import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBodyIndex,
  tokenize,
  MAX_TOKEN_LENGTH,
  type BodyIndex,
  type DocumentSet,
  type IndexEntry,
} from "../../src/core/body-index.ts";
import { must } from "../fakes/records.ts";
import { cell } from "../../src/core/cell.ts";

const docsOf = (index: BodyIndex, set: DocumentSet | null): readonly string[] =>
  set ? index.keys().filter((key) => set[index.docOf(key)]) : [];

const indexOf = (docs: Readonly<Record<string, string>>): BodyIndex => {
  const index = createBodyIndex();
  index.addAll(Object.entries(docs).map(([key, text]): IndexEntry => [key, tokenize(text)]));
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
  const many = Array.from({ length: 12_000 }, (_, i): IndexEntry => [`k${i}`, ["common", `w${i}`]]);
  index.addAll(many);
  index.removeAll(many.slice(0, 11_000).map(([key]) => key));
  index.addAll([["new", ["common"]]]);
  const set = index.match({ value: "common" });
  assert.equal(docsOf(index, set).length, 1001);
  assert.deepEqual(docsOf(index, index.match({ value: "w11999" })), ["k11999"]);
});

test("bodyWords: plain words, wildcard words, and pieces split at other characters", async () => {
  const { bodyWords } = await import("../../src/core/body-index.ts");
  assert.deepEqual(bodyWords("radon inv*"), [{ word: "radon" }, { word: "inv" }]);
  assert.deepEqual(bodyWords("*gard re*ds"), [
    { segments: ["gard"], anchored: false, open: false, source: "*gard" },
    { segments: ["re", "ds"], anchored: true, open: false, source: "re*ds" },
  ]);
  assert.deepEqual(bodyWords("*gard*"), [{ segments: ["gard"], anchored: false, open: true, source: "*gard*" }]);
  // Other characters split words: "*@example.com" looks for words starting "example" and "com".
  assert.deepEqual(bodyWords("*@example.com"), [{ word: "example" }, { word: "com" }]);
  assert.deepEqual(bodyWords("* *a"), []);
});

test("wildcard words match tokens by pattern; whole ones in exact terms must end there", () => {
  const index = createBodyIndex();
  index.addAll([
    ["a", tokenize("kind regards")],
    ["b", tokenize("regardless of it")],
  ]);
  const docs = (term: { readonly value: string; readonly exact?: boolean }) => {
    const set = index.match(term);
    return set ? ["a", "b"].filter((key) => set[index.docOf(key)]) : [];
  };
  assert.deepEqual(docs({ value: "*gard" }), ["a", "b"]);
  assert.deepEqual(docs({ value: "*gards" }), ["a"]);
  assert.deepEqual(docs({ value: "*gard* of", exact: true }), ["b"]);
  assert.deepEqual(docs({ value: "*gards of", exact: true }), []);
});

test("typing on a wildcard word narrows the previous matches to the same result as a fresh lookup", () => {
  const texts = { a: "kind regards", b: "a guard dog", c: "garden party", d: "vanguard" };
  const build = () => {
    const index = createBodyIndex();
    index.addAll(Object.entries(texts).map(([key, text]): IndexEntry => [key, tokenize(text)]));
    return index;
  };
  const docs = (index: BodyIndex, value: string) => {
    const set = index.match({ value });
    return set ? Object.keys(texts).filter((key) => set[index.docOf(key)]) : [];
  };
  const typed = build();
  for (const value of ["*ga", "*gar", "*gard"]) assert.deepEqual(docs(typed, value), docs(build(), value), value);
  assert.deepEqual(docs(typed, "*gard"), ["a", "c"]);
});

test("cached prefix and wildcard lookups pick up words added later", () => {
  const index = createBodyIndex();
  index.addAll([["a", ["radon"]]]);
  const docsOf = (value: string) => {
    const set = index.match({ value });
    return set ? ["a", "b", "c"].filter((key) => set[index.docOf(key)] === 1) : [];
  };
  assert.deepEqual(docsOf("rad"), ["a"]);
  assert.deepEqual(docsOf("*ado"), ["a"]);
  index.addAll([
    ["b", ["radar"]],
    ["c", ["radio", "regard"]],
  ]);
  assert.deepEqual(docsOf("rad"), ["a", "b", "c"]);
  assert.deepEqual(docsOf("radi"), ["c"]);
  assert.deepEqual(docsOf("*ado"), ["a"]);
  assert.deepEqual(docsOf("*ad"), ["a", "b", "c"]);
  assert.deepEqual(docsOf("rad reg"), ["c"]);
  assert.deepEqual(docsOf("rad rad"), ["a", "b", "c"]);
});

test("removed and replaced documents are compacted away: numbers, postings and words", () => {
  const index = createBodyIndex({ compactAfter: 2 });
  index.addAll([
    ["a", ["alpha", "shared"], []],
    ["b", ["beta", "shared"], ["x.pdf"]],
    ["c", ["gamma", "shared"], []],
  ]);
  // Reading a text again replaces its document: the old slot is removed.
  index.addAll([["a", ["alpha", "again", "shared"], []]]);
  index.removeAll(["c"]);
  // 2 removed of 4 slots: compacted, so per-query arrays have one entry per live document.
  const set = must(index.match({ value: "shared" }));
  assert.equal(set.length, 2);
  assert.deepEqual([...docsOf(index, set)].sort(), ["a", "b"]);
  assert.deepEqual(docsOf(index, index.match({ value: "again" })), ["a"]);
  assert.equal(index.match({ value: "gamma" }), null, "words of removed documents are gone");
  assert.equal(index.hasAttachments(index.docOf("b")), true);
  assert.equal(index.hasAttachments(index.docOf("a")), false);
  assert.deepEqual([...index.keys()].sort(), ["a", "b"]);
  // Prefix lookups cached before compaction still work after it.
  index.addAll([["d", ["alphabet"], []]]);
  assert.deepEqual([...docsOf(index, index.match({ value: "alp" }))].sort(), ["a", "d"]);
});

test("packed postings answer like unpacked ones, through adds, replacements, removals and compaction", () => {
  const seed = cell(5);
  const rand = (below: number): number => {
    seed.update((value) => (value * 16807) % 2147483647);
    return seed.get() % below;
  };
  const vocabulary = ["radon", "regard", "rad", "reg", "invoice", "inv", "budget", "bu", "ra", "zz"];
  const textOf = (): readonly string[] =>
    tokenize(Array.from({ length: 1 + rand(6) }, () => vocabulary[rand(vocabulary.length)]).join(" "));
  const loose = createBodyIndex({ compactAfter: 1e9, packAfter: 1e9 });
  const tight = createBodyIndex({ compactAfter: 5, packAfter: 7 });
  const matchedKeys = (index: BodyIndex, value: string, exact: boolean): readonly string[] => {
    const set = index.match({ value, exact });
    return set
      ? index
          .keys()
          .filter((key) => set[index.docOf(key)] === 1)
          .sort()
      : [];
  };
  for (let step = 0; step < 400; step++) {
    const key = `m${rand(40)}`;
    if (rand(4) === 0) {
      loose.removeAll([key]);
      tight.removeAll([key]);
    } else {
      const entry = [key, textOf()] as const;
      loose.addAll([entry]);
      tight.addAll([entry]);
    }
    if (rand(10) === 0) tight.pack();
    for (const value of ["ra", "radon reg", "inv", "bu zz", "*gard", "regard"]) {
      for (const exact of [false, true]) {
        assert.deepEqual(matchedKeys(tight, value, exact), matchedKeys(loose, value, exact), `${value} at ${step}`);
      }
    }
  }
});

test("a snapshot, stored and restored, answers like the index it was taken of, and takes changes after", () => {
  const original = createBodyIndex({ compactAfter: 2 });
  original.addAll([
    ["a", tokenize("your radon regard"), ["x.pdf"]],
    ["b", tokenize("budget invoice"), []],
    ["c", tokenize("radon budget")],
  ]);
  original.removeAll(["b"]);
  original.addAll([["d", tokenize("regard invoice")]]);
  const restored = createBodyIndex({ compactAfter: 2 });
  assert.equal(restored.restore(structuredClone(original.snapshot())), true);
  for (const value of ["radon", "re", "budget", "inv", "radon regard", "*gard"]) {
    assert.deepEqual(docsOf(restored, restored.match({ value })), docsOf(original, original.match({ value })), value);
  }
  assert.equal(restored.size(), 3);
  assert.equal(restored.hasAttachments(restored.docOf("a")), true);
  assert.equal(restored.isStale("c"), true, "unknown attachments stay unknown");
  restored.addAll([["e", tokenize("radon zebra")]]);
  restored.removeAll(["a", "c"]);
  assert.deepEqual(docsOf(restored, restored.match({ value: "radon" })), ["e"]);
  assert.deepEqual(docsOf(restored, restored.match({ value: "zeb" })), ["e"]);
});

test("documents added as stale are found, and read again until replaced; the snapshot keeps the mark", () => {
  const index = createBodyIndex();
  index.addAll([
    ["a", tokenize("radon"), ["x.pdf"], true],
    ["b", tokenize("radon"), ["y.pdf"]],
  ]);
  assert.deepEqual(docsOf(index, index.match({ value: "radon" })), ["a", "b"]);
  assert.equal(index.isStale("a"), true);
  assert.equal(index.isStale("b"), false);
  const restored = createBodyIndex();
  assert.equal(restored.restore(structuredClone(index.snapshot())), true);
  assert.equal(restored.isStale("a"), true);
  assert.equal(restored.isStale("b"), false);
  restored.addAll([["a", tokenize("radon regard"), ["x.pdf"]]]);
  assert.equal(restored.isStale("a"), false);
});

test("restore refuses what is no valid snapshot, and leaves the index as it was", () => {
  const index = indexOf({ a: "radon" });
  const good = createBodyIndex();
  good.addAll([["x", tokenize("radon regard")]]);
  const valid = good.snapshot();
  const broken: readonly unknown[] = [
    null,
    "snapshot",
    { ...valid, format: 0 },
    { ...valid, packed: [0, 0] },
    { ...valid, packed: Uint32Array.of(0, 7) },
    { ...valid, starts: Uint32Array.of(0, 2) },
    { ...valid, keys: ["x", "x"], attached: Int8Array.of(-1, -1), stale: Uint8Array.of(0, 0) },
    { ...valid, stale: undefined },
  ];
  for (const snapshot of broken) assert.equal(index.restore(snapshot), false, JSON.stringify(snapshot));
  assert.deepEqual(docsOf(index, index.match({ value: "radon" })), ["a"]);
});

test("ß is spelled out as ss in the text", () => {
  assert.deepEqual(tokenize("Grüße aus der Straße"), ["grusse", "aus", "der", "strasse"]);
  const index = indexOf({ a: "Viele Grüße", b: "Viele Grüsse", c: "Gras" });
  assert.deepEqual(docsOf(index, index.match({ value: "grusse" })), ["a", "b"]);
});

test("the words of attachment names are found like words of the text", () => {
  const index = createBodyIndex();
  index.addAll([
    ["a", tokenize("Here is the contract"), ["Contract_2026.pdf"]],
    ["b", tokenize("No attachment here"), []],
    ["c", tokenize("Photos"), ["Strand.jpg", "pdf-reader.txt"]],
  ]);
  assert.deepEqual(docsOf(index, index.match({ value: "pdf" })), ["a", "c"]);
  assert.deepEqual(docsOf(index, index.match({ value: "contract.pdf" })), ["a"]);
  assert.deepEqual(docsOf(index, index.match({ value: "strand jpg" })), ["c"]);
  assert.deepEqual(docsOf(index, index.match({ value: "contract here" })), ["a"]);
  // A word can be in both the text and an attachment name.
  const both = createBodyIndex();
  both.addAll([
    ["a", tokenize("the contract"), ["contract.txt"]],
    ["b", tokenize("contract"), ["scan.pdf"]],
  ]);
  assert.deepEqual(docsOf(both, both.match({ value: "contract" })), ["a", "b"]);
  assert.deepEqual(docsOf(both, both.match({ value: "contract pdf" })), ["b"]);
});
