import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSettings,
  exclusionOf,
  ownExclusionOf,
  withExclusion,
  isSearched,
  isTextRead,
  resolveOpenMode,
  sameExclusions,
} from "../../src/core/settings.ts";

const settings = (exclusions: unknown) => normalizeSettings({ exclusions });

test("normalizes whatever is stored", () => {
  assert.deepEqual(normalizeSettings(undefined), { exclusions: [], openMode: "folder" });
  assert.deepEqual(
    normalizeSettings({
      exclusions: [{ accountId: "a", path: "/INBOX/", scope: "text" }, { accountId: "a", scope: "bogus" }, null],
    }),
    { exclusions: [{ accountId: "a", path: "INBOX", scope: "text" }], openMode: "folder" },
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
  const text = withExclusion(settings([]), "a", "/INBOX", "text");
  const search = withExclusion(text, "a", "INBOX", "search");
  assert.deepEqual(search.exclusions, [{ accountId: "a", path: "INBOX", scope: "search" }]);
  assert.equal(ownExclusionOf(search, "a", "INBOX"), "search");
  assert.equal(ownExclusionOf(search, "a", "INBOX/sub"), null, "inherited is not own");
  assert.deepEqual(withExclusion(search, "a", "INBOX", null).exclusions, []);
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

test("the open mode defaults to showing the message in its folder", () => {
  assert.equal(normalizeSettings({ openMode: "tab" }).openMode, "tab");
  assert.equal(normalizeSettings({ openMode: "nonsense" }).openMode, "folder");
});

test("resolveOpenMode: no modifier opens the default; the modifier matching it shows the folder", () => {
  assert.equal(resolveOpenMode(null, "folder"), "folder");
  assert.equal(resolveOpenMode("tab", "folder"), "tab");
  assert.equal(resolveOpenMode(null, "tab"), "tab");
  assert.equal(resolveOpenMode("tab", "tab"), "folder");
  assert.equal(resolveOpenMode("window", "tab"), "window");
  assert.equal(resolveOpenMode("window", "window"), "folder");
});

test("sameExclusions ignores other settings", () => {
  const a = normalizeSettings({ exclusions: [{ accountId: "a", path: "", scope: "text" }] });
  assert.equal(sameExclusions(a, { ...a, openMode: "tab" }), true);
  assert.equal(sameExclusions(a, normalizeSettings()), false);
});
