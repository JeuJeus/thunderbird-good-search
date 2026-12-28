import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsOf, toggled } from "../../src/options/rows.js";
import { normalizeSettings } from "../../src/core/settings.js";

const accounts = [
  {
    id: "a",
    name: "Outlook",
    rootFolder: {
      subFolders: [
        { name: "Inbox", path: "/INBOX", subFolders: [{ name: "Lists", path: "/INBOX/Lists", subFolders: [] }] },
        { name: "Junk", path: "/Junk" },
      ],
    },
  },
  { id: "b", name: "Local Folders", rootFolder: { subFolders: [] } },
];

const view = (rows) =>
  rows.map(
    (r) =>
      `${"  ".repeat(r.depth)}${r.name} ${r.searched ? "S" : "-"}${r.textRead ? "T" : "-"}${r.searchLocked ? "!" : ""}${r.textLocked ? "?" : ""}`,
  );

test("lists accounts and folders in tree order, all on by default", () => {
  assert.deepEqual(view(rowsOf(accounts, normalizeSettings())), [
    "Outlook ST",
    "  Inbox ST",
    "    Lists ST",
    "  Junk ST",
    "Local Folders ST",
  ]);
  assert.deepEqual(
    rowsOf(accounts, normalizeSettings()).map((r) => r.path),
    ["", "INBOX", "INBOX/Lists", "Junk", ""],
  );
});

test("exclusions show on the folder and lock its subfolders", () => {
  let settings = normalizeSettings();
  const rows = rowsOf(accounts, settings);
  settings = toggled(settings, rows[0], "textRead", false);
  settings = toggled(settings, rows[3], "searched", false);
  assert.deepEqual(view(rowsOf(accounts, settings)), [
    "Outlook S-",
    "  Inbox S-?",
    "    Lists S-?",
    "  Junk --?",
    "Local Folders ST",
  ]);

  settings = toggled(settings, rows[1], "searched", false);
  assert.deepEqual(view(rowsOf(accounts, settings)).slice(1, 3), ["  Inbox --?", "    Lists --!?"]);

  settings = toggled(settings, rows[0], "textRead", true);
  settings = toggled(settings, rows[1], "searched", true);
  assert.deepEqual(view(rowsOf(accounts, settings)), [
    "Outlook ST",
    "  Inbox ST",
    "    Lists ST",
    "  Junk --?",
    "Local Folders ST",
  ]);
});

import { visibleRows, exclusionsInside, rowKey } from "../../src/options/rows.js";

test("collapsed by default: only accounts show; expanding opens one level at a time", () => {
  const rows = rowsOf(accounts, normalizeSettings());
  const names = (expanded) => visibleRows(rows, new Set(expanded)).map((r) => r.name);
  assert.deepEqual(names([]), ["Outlook", "Local Folders"]);
  assert.deepEqual(names([rowKey("a", "")]), ["Outlook", "Inbox", "Junk", "Local Folders"]);
  assert.deepEqual(names([rowKey("a", ""), rowKey("a", "INBOX")]), [
    "Outlook",
    "Inbox",
    "Lists",
    "Junk",
    "Local Folders",
  ]);
  assert.deepEqual(
    names([rowKey("a", "INBOX")]),
    ["Outlook", "Local Folders"],
    "a collapsed account hides everything in it",
  );
  assert.deepEqual(
    rows.map((r) => r.hasChildren),
    [true, true, false, false, false],
  );
});

test("counts the exclusions hidden inside a row", () => {
  const settings = normalizeSettings({
    exclusions: [
      { accountId: "a", path: "INBOX/Lists", scope: "search" },
      { accountId: "a", path: "Junk", scope: "text" },
    ],
  });
  const rows = rowsOf(accounts, settings);
  assert.deepEqual(
    rows.map((r) => exclusionsInside(rows, r)),
    [2, 1, 0, 0, 0],
  );
});

test("account rows carry their type; accountTypeOf labels it and marks server accounts", async () => {
  const { accountTypeOf } = await import("../../src/options/rows.js");
  const rows = rowsOf(
    [
      { ...accounts[0], type: "imap" },
      { ...accounts[1], type: "none" },
    ],
    normalizeSettings(),
  );
  assert.deepEqual(
    rows.filter((r) => r.depth === 0).map((r) => r.type),
    ["imap", "none"],
  );
  assert.equal(rows.find((r) => r.depth > 0).type, undefined);
  assert.deepEqual(accountTypeOf("imap"), { label: "IMAP", remote: true });
  assert.deepEqual(accountTypeOf("ews"), { label: "Exchange", remote: true });
  assert.deepEqual(accountTypeOf("pop3"), { label: "POP3", remote: false });
  assert.equal(accountTypeOf("something-new"), null);
  assert.equal(accountTypeOf(undefined), null);
});
