import { test } from "node:test";
import assert from "node:assert/strict";
import { toRecord, placeOf, MAX_FIELD_LENGTH } from "../../src/core/record.ts";

const header = {
  id: 42,
  headerMessageId: "abc@example.com",
  subject: "Invoice March",
  author: "Ann <ann@example.com>",
  recipients: ["bob@example.com"],
  ccList: ["Cy <cy@example.com>"],
  bccList: [],
  date: new Date("2026-03-01T10:00:00Z"),
  read: false,
  flagged: true,
  folder: { id: "acc1://INBOX/Work", accountId: "acc1", name: "Work", path: "/INBOX/Work" },
};

test("maps a MessageHeader onto a plain, serializable record", () => {
  assert.deepEqual(toRecord(header), {
    id: 42,
    headerMessageId: "abc@example.com",
    subject: "Invoice March",
    author: "Ann <ann@example.com>",
    recipients: "bob@example.com, Cy <cy@example.com>",
    date: Date.parse("2026-03-01T10:00:00Z"),
    read: false,
    flagged: true,
    tags: [],
    headersOnly: false,
    folderId: "acc1://INBOX/Work",
    accountId: "acc1",
    folder: "INBOX/Work",
  });
});

test("tolerates missing optional fields", () => {
  const record = toRecord({ id: 1, folder: { id: "f", accountId: "acc", path: "/" } });
  assert.equal(record.subject, "");
  assert.equal(record.author, "");
  assert.equal(record.recipients, "");
  assert.equal(record.date, 0);
  assert.equal(record.folder, "");
});

test("placeOf puts the account name before the folder path", () => {
  assert.equal(placeOf({ account: "Work", folder: "INBOX/Lists" }), "Work/INBOX/Lists");
  assert.equal(placeOf({ account: "", folder: "INBOX" }), "INBOX");
  assert.equal(placeOf({ folder: "INBOX" }), "INBOX");
});

test("cuts overlong header fields, so one message cannot slow every search", () => {
  const record = toRecord({
    ...header,
    subject: "x".repeat(50_000),
    recipients: Array.from({ length: 5000 }, () => "a@example.com"),
  });
  assert.equal(record.subject.length, MAX_FIELD_LENGTH.subject);
  assert.equal(record.recipients.length, MAX_FIELD_LENGTH.recipients);
});
