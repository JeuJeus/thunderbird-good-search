// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a message header does not say about a message, added to its record:
//   account    the account's name (headers only carry its id)
//   tagNames   the names of its tags (headers only carry their keys)
//   discarded  whether it is in a Trash or Junk folder, or a folder below one
//              (folders deleted in Thunderbird move into the Trash)
// load() reads them from Thunderbird; call it again when accounts, folders or tags change.

import { folderPath } from "../core/record.js";

const DISCARDED_USES = ["trash", "junk"];

const isWithin = (path, root) => path === root || path.startsWith(`${root}/`);

export const createLabeler = ({ api, log = console.warn }) => {
  let accountNames = new Map();
  let discardedRoots = [];
  let tagNames = new Map();

  const loadTags = async () => {
    try {
      tagNames = new Map((await api.messages.tags.list()).map((tag) => [tag.key, tag.tag]));
    } catch (error) {
      log("[good-search] could not list the tags:", error);
    }
  };

  const loadAccounts = async () => {
    try {
      accountNames = new Map((await api.accounts.list(false)).map((account) => [account.id, account.name]));
    } catch (error) {
      log("[good-search] could not list the accounts:", error);
    }
  };

  const loadFolders = async () => {
    try {
      discardedRoots = (await api.folders.query({}))
        .filter((folder) => folder.specialUse?.some((use) => DISCARDED_USES.includes(use)))
        .map((folder) => ({ accountId: folder.accountId, path: folderPath(folder.path) }));
    } catch (error) {
      log("[good-search] could not list the folders:", error);
    }
  };

  return {
    load: () => Promise.all([loadAccounts(), loadFolders(), loadTags()]),
    label: (record) => ({
      ...record,
      account: accountNames.get(record.accountId) ?? "",
      tagNames: (record.tags ?? []).map((key) => tagNames.get(key) ?? key),
      discarded: discardedRoots.some(
        (root) => root.accountId === record.accountId && isWithin(record.folder, root.path),
      ),
    }),
  };
};
