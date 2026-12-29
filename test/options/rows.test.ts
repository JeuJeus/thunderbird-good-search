import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsOf, toggled, type Row } from "../../src/options/rows.ts";
import type { MailAccount, MailFolder } from "../../src/thunderbird.ts";
import type { Settings } from "../../src/core/settings.ts";
import { must } from "../fakes/records.ts";
import { normalizeSettings } from "../../src/core/settings.ts";

/** A folder of account "a", and the folders inside it. */
const tree = (name: string, path: string, subFolders: readonly MailFolder[] = []): MailFolder => ({
  id: `a:${path}`,
  accountId: "a",
  name,
  path,
  subFolders,
});

const accounts: readonly MailAccount[] = [
  {
    id: "a",
    name: "Outlook",
    rootFolder: tree("", "/", [tree("Inbox", "/INBOX", [tree("Lists", "/INBOX/Lists")]), tree("Junk", "/Junk")]),
  },
  { id: "b", name: "Local Folders", rootFolder: { id: "b:/", accountId: "b", path: "/", subFolders: [] } },
];

const view = (rows: readonly Row[]): readonly string[] =>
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
  const rows = rowsOf(accounts, normalizeSettings());
  const row = (i: number): Row => must(rows[i]);
  const flip = (settings: Settings, i: number, which: "searched" | "textRead", on: boolean): Settings =>
    toggled(settings, row(i), which, on);
  const excluded = flip(flip(normalizeSettings(), 0, "textRead", false), 3, "searched", false);
  assert.deepEqual(view(rowsOf(accounts, excluded)), [
    "Outlook S-",
    "  Inbox S-?",
    "    Lists S-?",
    "  Junk --?",
    "Local Folders ST",
  ]);

  const inboxOff = flip(excluded, 1, "searched", false);
  assert.deepEqual(view(rowsOf(accounts, inboxOff)).slice(1, 3), ["  Inbox --?", "    Lists --!?"]);

  const back = flip(flip(inboxOff, 0, "textRead", true), 1, "searched", true);
  assert.deepEqual(view(rowsOf(accounts, back)), [
    "Outlook ST",
    "  Inbox ST",
    "    Lists ST",
    "  Junk --?",
    "Local Folders ST",
  ]);
});

import { visibleRows, exclusionsInside, rowKey } from "../../src/options/rows.ts";

test("collapsed by default: only accounts show; expanding opens one level at a time", () => {
  const rows = rowsOf(accounts, normalizeSettings());
  const names = (expanded: readonly string[]) => visibleRows(rows, new Set(expanded)).map((r) => r.name);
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
  const { accountTypeOf } = await import("../../src/options/rows.ts");
  const rows = rowsOf(
    [
      { ...must(accounts[0]), type: "imap" },
      { ...must(accounts[1]), type: "none" },
    ],
    normalizeSettings(),
  );
  assert.deepEqual(
    rows.filter((r) => r.depth === 0).map((r) => r.type),
    ["imap", "none"],
  );
  assert.equal(must(rows.find((r) => r.depth > 0)).type, undefined);
  assert.deepEqual(accountTypeOf("imap"), { label: "IMAP", remote: true });
  assert.deepEqual(accountTypeOf("ews"), { label: "Exchange", remote: true });
  assert.deepEqual(accountTypeOf("pop3"), { label: "POP3", remote: false });
  assert.equal(accountTypeOf("something-new"), null);
  assert.equal(accountTypeOf(undefined), null);
});

test("turning Search off and on again keeps a folder's own Text off", () => {
  const rows = rowsOf(accounts, normalizeSettings());
  const inbox = must(rows[1]);
  const textOff = toggled(normalizeSettings(), inbox, "textRead", false);
  const searchOff = toggled(textOff, inbox, "searched", false);
  assert.deepEqual(view(rowsOf(accounts, searchOff)).slice(1, 2), ["  Inbox --?"]);
  const searchOn = toggled(searchOff, inbox, "searched", true);
  assert.deepEqual(view(rowsOf(accounts, searchOn)).slice(1, 2), ["  Inbox S-"]);
});
