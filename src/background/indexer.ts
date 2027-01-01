// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads messages out of Thunderbird. `api` is the `messenger` namespace (or a fake).

import { cell } from "../core/cell.ts";
import { toRecord, type MessageRecord } from "../core/record.ts";
import type { MailFolder, MessageHeader, MessageList, Messenger } from "../thunderbird.ts";
import { mapLimit } from "./async.ts";

/**
 * How many folders are listed at once. Each folder costs a round trip or more
 * (about 23 ms measured, across 631 folders), so waiting on one at a time was slow.
 */
export const FOLDER_CONCURRENCY = 4;

/** Folders that hold messages of their own: no account roots, saved searches, tag or unified folders. */
export const isIndexable = (folder: MailFolder): boolean =>
  !folder.isRoot && !folder.isVirtual && !folder.isTag && !folder.isUnified;

type MessagesApi = Pick<Messenger, "messages">;

/** Yield the pages of messages of a (possibly paginated) MessageList. */
export async function* pagesOf(
  api: MessagesApi,
  messageList: MessageList,
): AsyncGenerator<readonly MessageHeader[], void, undefined> {
  yield messageList.messages;
  if (messageList.id) yield* pagesOf(api, await api.messages.continueList(messageList.id));
}

export interface CrawlProgress {
  readonly foldersDone: number;
  readonly foldersTotal: number;
}

export interface CrawlOptions {
  readonly api: Pick<Messenger, "messages" | "folders">;
  /** Folders for which this is true are left out, so a crawl can resume. */
  readonly skip?: (folderId: string) => boolean;
  /** Folders this rejects are not counted at all (excluded by the user). */
  readonly include?: (folder: MailFolder) => boolean;
  readonly onPage: (records: readonly MessageRecord[]) => Promise<void> | void;
  readonly onFolderDone?: (folderId: string) => Promise<void> | void;
  readonly onProgress?: (progress: CrawlProgress) => void;
  readonly onError?: (folderId: string, error: unknown) => void;
  /** How many folders are listed at once. */
  readonly concurrency?: number;
}

const noop = (): void => undefined;

/** Hand every message of one folder, as records, to `onPage`, page by page. */
const crawlFolder = async ({ api, onPage, onFolderDone = noop }: CrawlOptions, folder: MailFolder): Promise<void> => {
  for await (const page of pagesOf(api, await api.messages.list(folder.id))) await onPage(page.map(toRecord));
  await onFolderDone(folder.id);
};

/** Walk all indexable folders, a few at once, and hand their messages, as records, to `onPage`. */
export const crawl = async (options: CrawlOptions): Promise<readonly MailFolder[]> => {
  const {
    api,
    skip = () => false,
    include = () => true,
    onProgress = noop,
    onError = noop,
    concurrency = FOLDER_CONCURRENCY,
  } = options;
  const folders = (await api.folders.query({})).filter((folder) => isIndexable(folder) && include(folder));
  const todo = folders.filter((folder) => !skip(folder.id));
  const done = cell(folders.length - todo.length);
  onProgress({ foldersDone: done.get(), foldersTotal: folders.length });

  await mapLimit(todo, concurrency, async (folder) => {
    await crawlFolder(options, folder).catch((error: unknown) => {
      onError(folder.id, error);
    });
    done.update((count) => count + 1);
    onProgress({ foldersDone: done.get(), foldersTotal: folders.length });
  });
  return folders;
};
