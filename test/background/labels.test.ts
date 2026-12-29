import { test } from "node:test";
import assert from "node:assert/strict";
import { createLabeler, type LabelApi } from "../../src/background/labels.ts";
import type { MessageRecord } from "../../src/core/record.ts";
import type { MailAccount, MailFolder } from "../../src/thunderbird.ts";
import { folder as fakeFolder } from "../fakes/thunderbird.ts";
import { messageRecord } from "../fakes/records.ts";

const api = (
  folders: readonly MailFolder[],
  accounts: readonly MailAccount[] = [{ id: "acc", name: "Work" }],
): LabelApi => ({
  accounts: { list: () => Promise.resolve(accounts) },
  folders: { query: () => Promise.resolve(folders) },
  messages: { tags: { list: () => Promise.resolve([{ key: "$label1", tag: "Important", color: "#FF0000" }]) } },
});

const where = (accountId: string, path: string, specialUse: readonly string[]): MailFolder =>
  fakeFolder(path, { accountId, path, specialUse });

const folders = [
  where("acc", "/INBOX", ["inbox"]),
  where("acc", "/Trash", ["trash"]),
  where("acc", "/Trash/Old", []),
  where("acc", "/Spam", ["junk"]),
  where("other", "/Bin", ["trash"]),
];

const noLog = (): void => undefined;

/** A record of `accountId`'s `folder`, with `tags`. */
const at = (accountId: string, folder: string, tags: readonly string[] = []): MessageRecord =>
  messageRecord({ id: 1, accountId, folder, tags });

const labeled = async (record: MessageRecord, list: readonly MailFolder[] = folders): Promise<MessageRecord> => {
  const labeler = createLabeler({ api: api(list), log: noLog });
  await labeler.load();
  return labeler.label(record);
};

test("adds the account name, or nothing for an unknown account", async () => {
  assert.equal((await labeled(at("acc", "INBOX"))).account, "Work");
  assert.equal((await labeled(at("gone", "INBOX"))).account, "");
});

test("marks messages in Trash, Junk and the folders below them as discarded", async () => {
  const discarded = async (accountId: string, folder: string) => (await labeled(at(accountId, folder))).discarded;
  assert.equal(await discarded("acc", "Trash"), true);
  assert.equal(await discarded("acc", "Trash/Old"), true);
  assert.equal(await discarded("acc", "Spam"), true);
  assert.equal(await discarded("acc", "INBOX"), false);
  assert.equal(await discarded("acc", "Trashy"), false);
  assert.equal(await discarded("acc", "Bin"), false);
  assert.equal(await discarded("other", "Bin"), true);
});

test("a failing API leaves records unlabeled instead of throwing", async () => {
  const labeler = createLabeler({
    api: {
      accounts: { list: () => Promise.reject(new Error("no")) },
      folders: { query: () => Promise.resolve([]) },
      messages: { tags: { list: () => Promise.reject(new Error("no")) } },
    },
    log: noLog,
  });
  await labeler.load();
  assert.deepEqual(labeler.label(at("acc", "INBOX", ["$label1"])), {
    ...at("acc", "INBOX", ["$label1"]),
    account: "",
    tagNames: ["$label1"],
    discarded: false,
  });
});

test("adds the names of a message's tags, keeping the key of an unknown tag", async () => {
  const record = await labeled(at("acc", "INBOX", ["$label1", "custom"]));
  assert.deepEqual(record.tagNames, ["Important", "custom"]);
  assert.deepEqual((await labeled(at("acc", "INBOX"))).tagNames, []);
});
