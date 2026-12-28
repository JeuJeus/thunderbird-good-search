// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads messages out of Thunderbird. `api` is the `messenger` namespace (or a fake).

import { toRecord } from "../core/record.js";

/** Folders that hold messages of their own: no account roots, saved searches, tag or unified folders. */
export const isIndexable = (folder) => !folder.isRoot && !folder.isVirtual && !folder.isTag && !folder.isUnified;

/** Yield the pages of messages of a (possibly paginated) MessageList. */
export async function* pagesOf(api, messageList) {
  let page = messageList;
  while (page) {
    yield page.messages;
    page = page.id ? await api.messages.continueList(page.id) : null;
  }
}

const noop = () => {};

/**
 * Walk all indexable folders and hand their messages, as records, to `onPage`.
 * Folders for which `skip(folderId)` is true are left out, so a crawl can resume;
 * folders `include(folder)` rejects are not counted at all (excluded by the user).
 */
export const crawl = async ({
  api,
  skip = () => false,
  include = () => true,
  onPage,
  onFolderDone = noop,
  onProgress = noop,
  onError = noop,
}) => {
  const folders = (await api.folders.query({})).filter((folder) => isIndexable(folder) && include(folder));
  const todo = folders.filter((folder) => !skip(folder.id));
  let foldersDone = folders.length - todo.length;
  onProgress({ foldersDone, foldersTotal: folders.length });

  for (const folder of todo) {
    try {
      for await (const page of pagesOf(api, await api.messages.list(folder.id))) {
        await onPage(page.map(toRecord));
      }
      await onFolderDone(folder.id);
    } catch (error) {
      onError(folder.id, error);
    }
    onProgress({ foldersDone: ++foldersDone, foldersTotal: folders.length });
  }
  return folders;
};
