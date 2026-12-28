// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a message header does not say about a message, added to its record:
//   account    the account's name (headers only carry its id)
//   discarded  whether it is in a Trash or Junk folder, or a folder below one
//              (folders deleted in Thunderbird move into the Trash)
// load() reads both from Thunderbird; call it again when accounts or folders change.

import { folderPath } from "../core/record.js";

const DISCARDED_USES = ["trash", "junk"];

const isWithin = (path, root) => path === root || path.startsWith(`${root}/`);

export const createLabeler = ({ api, log = console.warn }) => {
  let accountNames = new Map();
  let discardedRoots = [];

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
    load: () => Promise.all([loadAccounts(), loadFolders()]),
    label: (record) => ({
      ...record,
      account: accountNames.get(record.accountId) ?? "",
      discarded: discardedRoots.some(
        (root) => root.accountId === record.accountId && isWithin(record.folder, root.path),
      ),
    }),
  };
};
