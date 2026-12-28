import { test } from "node:test";
import assert from "node:assert/strict";
import { createLabeler } from "../../src/background/labels.js";

const api = (folders, accounts = [{ id: "acc", name: "Work" }]) => ({
  accounts: { list: async () => accounts },
  folders: { query: async () => folders },
});

const folders = [
  { accountId: "acc", path: "/INBOX", specialUse: ["inbox"] },
  { accountId: "acc", path: "/Trash", specialUse: ["trash"] },
  { accountId: "acc", path: "/Trash/Old", specialUse: [] },
  { accountId: "acc", path: "/Spam", specialUse: ["junk"] },
  { accountId: "other", path: "/Bin", specialUse: ["trash"] },
];

const labeled = async (record, list = folders) => {
  const labeler = createLabeler({ api: api(list), log: () => {} });
  await labeler.load();
  return labeler.label(record);
};

test("adds the account name, or nothing for an unknown account", async () => {
  assert.equal((await labeled({ accountId: "acc", folder: "INBOX" })).account, "Work");
  assert.equal((await labeled({ accountId: "gone", folder: "INBOX" })).account, "");
});

test("marks messages in Trash, Junk and the folders below them as discarded", async () => {
  const discarded = async (accountId, folder) => (await labeled({ accountId, folder })).discarded;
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
    api: { accounts: { list: async () => Promise.reject(new Error("no")) }, folders: { query: async () => [] } },
    log: () => {},
  });
  await labeler.load();
  assert.deepEqual(labeler.label({ accountId: "acc", folder: "INBOX" }), {
    accountId: "acc",
    folder: "INBOX",
    account: "",
    discarded: false,
  });
});
