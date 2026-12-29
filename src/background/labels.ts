// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a message header does not say about a message, added to its record:
//   account    the account's name (headers only carry its id)
//   tagNames   the names of its tags (headers only carry their keys)
//   discarded  whether it is in a Trash or Junk folder, or a folder below one
//              (folders deleted in Thunderbird move into the Trash)
// load() reads them from Thunderbird; call it again when accounts, folders or tags change.

import { cell } from "../core/cell.ts";
import { folderPath, type MessageRecord } from "../core/record.ts";
import type { Messenger } from "../thunderbird.ts";

const DISCARDED_USES: readonly string[] = ["trash", "junk"];

const isWithin = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

interface Root {
  readonly accountId: string;
  readonly path: string;
}

export interface Labeler {
  readonly load: () => Promise<unknown>;
  readonly label: (record: MessageRecord) => MessageRecord;
}

export type Log = (message: string, error?: unknown) => void;

/** The calls the labeler makes. */
export interface LabelApi {
  readonly accounts: Pick<Messenger["accounts"], "list">;
  readonly folders: Pick<Messenger["folders"], "query">;
  readonly messages: { readonly tags: Pick<Messenger["messages"]["tags"], "list"> };
}

export const createLabeler = ({ api, log = console.warn }: { readonly api: LabelApi; readonly log?: Log }): Labeler => {
  const accountNames = cell<ReadonlyMap<string, string>>(new Map());
  const discardedRoots = cell<readonly Root[]>([]);
  const tagNames = cell<ReadonlyMap<string, string>>(new Map());

  /** Load one kind of label; if Thunderbird cannot list it, keep what was there. */
  const loading = async (what: string, load: () => Promise<void>): Promise<void> => {
    try {
      await load();
    } catch (error) {
      log(`[good-search] could not list the ${what}:`, error);
    }
  };

  const loadTags = (): Promise<void> =>
    loading("tags", async () => {
      tagNames.set(new Map((await api.messages.tags.list()).map((tag) => [tag.key, tag.tag])));
    });

  const loadAccounts = (): Promise<void> =>
    loading("accounts", async () => {
      accountNames.set(new Map((await api.accounts.list(false)).map((account) => [account.id, account.name])));
    });

  const loadFolders = (): Promise<void> =>
    loading("folders", async () => {
      discardedRoots.set(
        (await api.folders.query({}))
          .filter((folder) => folder.specialUse?.some((use) => DISCARDED_USES.includes(use)))
          .map((folder) => ({ accountId: folder.accountId, path: folderPath(folder.path) })),
      );
    });

  return {
    load: () => Promise.all([loadAccounts(), loadFolders(), loadTags()]),
    label: (record) => ({
      ...record,
      account: accountNames.get().get(record.accountId ?? "") ?? "",
      tagNames: record.tags.map((key) => tagNames.get().get(key) ?? key),
      discarded: discardedRoots
        .get()
        .some((root) => root.accountId === record.accountId && isWithin(record.folder, root.path)),
    }),
  };
};
