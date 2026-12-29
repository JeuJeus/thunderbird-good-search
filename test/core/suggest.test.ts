import { test } from "node:test";
import assert from "node:assert/strict";
import { suggest, tokenAt, parseAddresses, buildVocabulary } from "../../src/core/suggest.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import { messageRecord } from "../fakes/records.ts";

const DAY = 86_400_000;
const NOW = new Date(2026, 5, 15, 12).getTime();

const entry = (fields: Partial<MessageRecord>): { readonly record: MessageRecord } => ({
  record: messageRecord({ id: 1, folder: "INBOX", account: "Work", date: NOW, tagNames: [], ...fields }),
});

const vocabulary = buildVocabulary(
  [
    entry({ author: "Ann Smith <ann@example.com>", recipients: "me@example.com" }),
    entry({ author: "Ann Smith <ann@example.com>", recipients: "me@example.com, Bo <bo@example.com>" }),
    entry({ author: "Anna Old <anna@example.com>", date: NOW - 400 * DAY }),
    entry({ author: "Bob <bob@example.com>", folder: "Lists/Annual", tagNames: ["Important", "To Do"] }),
  ],
  NOW,
);

const labels = (input: string, cursor?: number): readonly string[] =>
  suggest({ input, cursor, vocabulary, now: NOW }).items.map((i) => i.label);
const inserts = (input: string, cursor?: number): readonly string[] =>
  suggest({ input, cursor, vocabulary, now: NOW }).items.map((i) => i.insert);

test("tokenAt finds the word at the cursor, quotes included", () => {
  assert.deepEqual(tokenAt("from:ann inv", 12), { start: 9, end: 12, text: "inv" });
  assert.deepEqual(tokenAt("from:ann inv", 3), { start: 0, end: 8, text: "from:ann" });
  assert.deepEqual(tokenAt('in:"My Acc', 10), { start: 0, end: 10, text: 'in:"My Acc' });
  assert.deepEqual(tokenAt("ann ", 4), { start: 4, end: 4, text: "" });
});

test("parseAddresses reads names and addresses from header strings", () => {
  assert.deepEqual(parseAddresses('"Doe, Jo" <jo@x.org>, b@y.org, Cy <cy@z.org>'), [
    { name: "Doe, Jo", address: "jo@x.org" },
    { name: "", address: "b@y.org" },
    { name: "Cy", address: "cy@z.org" },
  ]);
  assert.deepEqual(parseAddresses("Just A Name"), [{ name: "Just A Name", address: "" }]);
  assert.deepEqual(parseAddresses(""), []);
});

test("buildVocabulary counts each value once, most used and recent first", () => {
  assert.deepEqual(
    vocabulary.author.map((a) => a.value),
    ["ann@example.com", "bob@example.com", "anna@example.com"],
  );
  assert.deepEqual(
    vocabulary.recipients.map((a) => a.value),
    ["me@example.com", "bo@example.com"],
  );
  assert.deepEqual(
    vocabulary.folder.map((f) => f.value),
    ["Work/INBOX", "Work/Lists/Annual"],
  );
  assert.deepEqual(
    vocabulary.tags.map((t) => t.value),
    ["Important", "To Do"],
  );
});

test("an empty box offers starting points; an empty word after others offers nothing", () => {
  assert.deepEqual(labels("", 0), ["from:", "in:", "is:unread", "newer:7d", "has:attachment", "tag:"]);
  assert.deepEqual(labels("ann ", 4), []);
});

test("a partial key offers the keys it starts", () => {
  assert.deepEqual(labels("fr").slice(0, 1), ["from:"]);
  assert.deepEqual(labels("i").slice(0, 2), ["in:", "is:"]);
  assert.deepEqual(inserts("-fr").slice(0, 1), ["-from:"]);
});

test("a key offers its values, ranked by match, use and recency", () => {
  assert.deepEqual(labels("from:an"), ["from:Ann Smith <ann@example.com>", "from:Anna Old <anna@example.com>"]);
  assert.deepEqual(inserts("from:an")[0], "from:ann@example.com ");
  assert.deepEqual(inserts("f:an")[0], "f:ann@example.com ");
  assert.deepEqual(inserts("-from:bob"), ["-from:bob@example.com "]);
  assert.deepEqual(labels("from:"), [
    "from:Ann Smith <ann@example.com>",
    "from:Bob <bob@example.com>",
    "from:Anna Old <anna@example.com>",
  ]);
  assert.deepEqual(labels("to:bo"), ["to:Bo <bo@example.com>"]);
});

test("values with spaces are quoted, and a quoted value still completes", () => {
  assert.deepEqual(inserts("tag:to"), ['tag:"To Do" ']);
  assert.deepEqual(inserts('tag:"to d'), ['tag:"To Do" ']);
  assert.deepEqual(inserts("in:annual"), ["in:Work/Lists/Annual "]);
});

test("fixed values: states, attachments and ages", () => {
  assert.deepEqual(labels("is:"), ["is:unread", "is:read", "is:flagged"]);
  assert.deepEqual(labels("is:f"), ["is:flagged"]);
  assert.deepEqual(labels("has:"), ["has:attachment"]);
  assert.deepEqual(labels("newer:"), ["newer:1d", "newer:7d", "newer:30d", "newer:6m", "newer:1y"]);
  assert.deepEqual(labels("older:3"), ["older:30d"]);
});

test("dates: this and last month and year first; a typed year offers its months", () => {
  assert.deepEqual(labels("after:"), [
    "after:2026-06",
    "after:2026-05",
    "after:2026",
    "after:2025",
    "after:2026-06-15",
  ]);
  assert.deepEqual(labels("before:2025-1"), ["before:2025-12", "before:2025-11", "before:2025-10"]);
});

test("a plain word offers senders, places and tags containing it, as filters", () => {
  assert.deepEqual(inserts("annu"), ["in:Work/Lists/Annual "]);
  assert.deepEqual(inserts("impo"), ["tag:Important "]);
  assert.deepEqual(inserts("anna"), ["from:anna@example.com "]);
  assert.deepEqual(inserts("a"), ["after:"]);
});

test("nothing for keys without values, or what is already typed", () => {
  assert.deepEqual(labels("subject:x"), []);
  assert.deepEqual(labels("is:unread"), []);
  assert.deepEqual(labels("zzz"), []);
});

test("suggestions replace only the word at the cursor", () => {
  const { start, end } = suggest({ input: "invoice fr march", cursor: 10, vocabulary, now: NOW });
  assert.deepEqual([start, end], [8, 10]);
});

test("parseAddresses stays fast on hostile input (no regex backtracking)", () => {
  const start = performance.now();
  parseAddresses(`a${" ".repeat(50_000)}b`);
  parseAddresses(`${'"'.repeat(20_000)}${"<".repeat(20_000)}`);
  assert.ok(performance.now() - start < 100);
});
