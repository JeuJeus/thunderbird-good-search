import { test } from "node:test";
import assert from "node:assert/strict";
import { snippet } from "../../src/core/snippet.ts";
import type { Highlighted } from "../../src/core/display.ts";
import { must } from "../fakes/records.ts";

const marked = ({ text, positions }: Highlighted): string => positions.map((i) => text.charAt(i)).join("");

test("shows the text around the first match, all matches highlighted", () => {
  const s = must(snippet("Hello Anna, your Radon Regard 9.0 has shipped. Enjoy the radon!", ["rad", "regard"]));
  assert.equal(s.text, "Hello Anna, your Radon Regard 9.0 has shipped. Enjoy the radon!");
  assert.equal(marked(s), "RadRegardrad");
});

test("only matches at word starts, like the index", () => {
  assert.equal(snippet("paradox", ["rad"]), null);
});

test("cuts long text at a word before the match and marks the cuts", () => {
  const text = `${"lorem ipsum ".repeat(20)}the Radon bike ${"dolor ".repeat(50)}`;
  const s = must(snippet(text, ["radon"], 60));
  assert.ok(s.text.startsWith("…"));
  assert.ok(s.text.endsWith("…"));
  assert.ok(s.text.length <= 62);
  assert.equal(marked(s), "Radon");
  assert.ok(!s.text.startsWith("…orem"), "starts at a word");
});

test("nothing for empty text or no match", () => {
  assert.equal(snippet("", ["x"]), null);
  assert.equal(snippet("abc", ["zz"]), null);
});

test("wildcard words are found and highlighted within words", () => {
  const s = must(snippet("Kind Regards, Ann", ["*gard"]));
  assert.equal(s.text, "Kind Regards, Ann");
  assert.deepEqual(s.positions, [7, 8, 9, 10]);
  assert.deepEqual(must(snippet("Kind Regards", ["re*ds"])).positions, [5, 6, 10, 11]);
});
