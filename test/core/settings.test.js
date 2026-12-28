import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSettings,
  exclusionOf,
  ownExclusionOf,
  withExclusion,
  isSearched,
  isTextRead,
} from "../../src/core/settings.js";

const settings = (exclusions) => normalizeSettings({ exclusions });

test("normalizes whatever is stored", () => {
  assert.deepEqual(normalizeSettings(undefined), { exclusions: [] });
  assert.deepEqual(
    normalizeSettings({
      exclusions: [{ accountId: "a", path: "/INBOX/", scope: "text" }, { accountId: "a", scope: "bogus" }, null],
    }),
    { exclusions: [{ accountId: "a", path: "INBOX", scope: "text" }] },
  );
});

test("an exclusion covers the folder and its subfolders, not lookalikes", () => {
  const s = settings([{ accountId: "a", path: "Lists", scope: "search" }]);
  assert.equal(exclusionOf(s, "a", "Lists"), "search");
  assert.equal(exclusionOf(s, "a", "/Lists/dev"), "search");
  assert.equal(exclusionOf(s, "a", "Listserv"), null);
  assert.equal(exclusionOf(s, "b", "Lists"), null);
});

test("an account exclusion covers all its folders; search wins over text", () => {
  const s = settings([
    { accountId: "a", path: "", scope: "text" },
    { accountId: "a", path: "Junk", scope: "search" },
  ]);
  assert.equal(exclusionOf(s, "a", "INBOX"), "text");
  assert.equal(exclusionOf(s, "a", "Junk"), "search");
  assert.equal(isSearched(s, { accountId: "a", folder: "INBOX" }), true);
  assert.equal(isTextRead(s, { accountId: "a", folder: "INBOX" }), false);
  assert.equal(isSearched(s, { accountId: "a", folder: "Junk/x" }), false);
  assert.equal(isTextRead(s, { accountId: "z", folder: "INBOX" }), true);
});

test("setting and clearing a folder's own exclusion", () => {
  let s = settings([]);
  s = withExclusion(s, "a", "/INBOX", "text");
  s = withExclusion(s, "a", "INBOX", "search");
  assert.deepEqual(s.exclusions, [{ accountId: "a", path: "INBOX", scope: "search" }]);
  assert.equal(ownExclusionOf(s, "a", "INBOX"), "search");
  assert.equal(ownExclusionOf(s, "a", "INBOX/sub"), null, "inherited is not own");
  s = withExclusion(s, "a", "INBOX", null);
  assert.deepEqual(s.exclusions, []);
});

test("normalizeSettings drops exclusions with a malformed path instead of throwing", () => {
  const settings = normalizeSettings({
    exclusions: [
      { accountId: "a", path: 42, scope: "search" },
      { accountId: "b", scope: "text" },
    ],
  });
  assert.deepEqual(settings.exclusions, [{ accountId: "b", path: "", scope: "text" }]);
});
