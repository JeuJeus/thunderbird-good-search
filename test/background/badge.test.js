import { test } from "node:test";
import assert from "node:assert/strict";
import { badgeFor, createBadge } from "../../src/background/badge.js";

const ready = { state: "ready", messages: 1234, foldersDone: 4, foldersTotal: 4 };

test("loading the index shows an ellipsis", () => {
  assert.deepEqual(badgeFor({ ...ready, state: "loading" }).text, "…");
});

test("crawling headers shows the share of folders done, in blue", () => {
  const badge = badgeFor({ state: "indexing", messages: 500, foldersDone: 1, foldersTotal: 3 });
  assert.deepEqual(badge, {
    text: "33%",
    color: "#0a84ff",
    title: "Good Search: indexing folder 1 of 3 (500 messages)",
  });
});

test("reading message text shows the share of texts read, in grey; never 100% before done", () => {
  const badge = badgeFor({ ...ready, text: { state: "indexing", done: 999, total: 1000 } });
  assert.equal(badge.text, "99%");
  assert.equal(badge.color, "#6b6a72");
  assert.match(badge.title, /reading message text, 999 of 1,000/);
  assert.equal(badgeFor({ ...ready, text: { state: "loading", done: 10, total: 0 } }).text, "…");
});

test("once everything is indexed: no badge, the message count in the tooltip", () => {
  const badge = badgeFor({ ...ready, text: { state: "ready", done: 1234, total: 1234 } });
  assert.equal(badge.text, "");
  assert.equal(badge.title, "Good Search: 1,234 messages");
});

test("createBadge only sends what changed, at most once per interval", async () => {
  const calls = [];
  const api = {
    action: {
      setBadgeText: async (d) => calls.push(["text", d.text]),
      setBadgeBackgroundColor: async (d) => calls.push(["color", d.color]),
      setTitle: async (d) => calls.push(["title", d.title]),
    },
  };
  let status = { state: "indexing", messages: 0, foldersDone: 0, foldersTotal: 2 };
  const badge = createBadge({ api, status: () => status, throttleMs: 5 });
  await badge.flush();
  assert.equal(calls.length, 3);

  status = { ...status, foldersDone: 1, messages: 10 };
  badge.update();
  badge.update();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.slice(3), [
    ["text", "50%"],
    ["title", "Good Search: indexing folder 1 of 2 (10 messages)"],
  ]);
});
