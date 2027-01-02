// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the search index complete and current: loads it, crawls what is missing,
// follows Thunderbird's change events, and persists everything to `store` so the
// index survives the background page being suspended and Thunderbird restarts.
//
// Thunderbird's message ids are only valid for one session. `session` tells
// whether the stored index belongs to the current session. If not, its records
// are carried over under negative ids (see isCarriedOver in core/record.ts), so
// they can be searched at once, and every folder is listed again: a fresh record
// replaces its carried-over twin (same folder and Message-ID), and a folder that
// was listed drops the carried-over records left in it (mail deleted meanwhile).

import { cell } from "../core/cell.ts";
import { folderPath, isCarriedOver, toRecord, type MessageRecord, type Place } from "../core/record.ts";
import type { HeaderStatus, IndexState } from "../protocol.ts";
import type { MailFolder, MessageHeader, MessageList, Messenger } from "../thunderbird.ts";
import { createQueue } from "./async.ts";
import { createEmitter } from "./emitter.ts";
import { crawl, pagesOf, type CrawlProgress } from "./indexer.ts";
import { createMessageIndex, type MessageIndex } from "./message-index.ts";
import type { SessionMarker, Store } from "./store.ts";
import type { Log } from "./labels.ts";

const DONE_FOLDERS = "doneFolders";

const idsOf = (headers: readonly MessageHeader[]): readonly number[] => headers.map((header) => header.id);

const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]));

/** Whether `labeled` adds nothing to `record` that it does not have already. */
const sameLabels = (record: MessageRecord, labeled: MessageRecord): boolean =>
  (Object.keys(labeled) as (keyof MessageRecord)[]).every((key) => sameValue(record[key], labeled[key]));

/** Where a folder is, as records give it. */
interface FolderPlace {
  readonly accountId: string;
  readonly folder: string;
}

const placeOfFolder = ({ accountId, path }: MailFolder): FolderPlace => ({ accountId, folder: folderPath(path) });

/** Whether `place` is the folder `root` or inside it. */
const isUnder = (place: Pick<Place, "accountId" | "folder">, root: FolderPlace): boolean =>
  place.accountId === root.accountId && (place.folder === root.folder || place.folder.startsWith(`${root.folder}/`));

/**
 * A change to one folder and the folders inside it: `gone` is where they were
 * (renamed, moved or deleted), `added` where they are now (renamed, moved or created).
 */
interface FolderChange {
  readonly gone?: MailFolder;
  readonly added?: MailFolder;
}

/** The stored ids of the crawled folders, whatever was stored. */
const folderIdsFrom = (stored: unknown): readonly string[] =>
  Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];

export interface IndexService {
  readonly index: MessageIndex;
  readonly status: () => HeaderStatus;
  readonly subscribe: (fn: (status: HeaderStatus) => void) => () => void;
  /** Register event listeners. Call synchronously at the top level of the background script. */
  readonly register: () => void;
  /**
   * Apply a change of `includes`: drop the messages it now rejects right away,
   * then crawl everything again to pick up the ones it now accepts.
   */
  readonly refilter: () => Promise<void>;
  /** Drop messages that turned out to be gone (see open.ts messageExists). */
  readonly forget: (ids: readonly number[]) => Promise<void>;
  /**
   * The current id of the message of record `id`: the id itself, or for a
   * carried-over record the id Thunderbird gives its message now. Null if that
   * message is gone; its record is then dropped.
   */
  readonly locate: (id: number) => Promise<number | null>;
  /**
   * Apply a change of `label` to the indexed messages it changes. In memory
   * only: stored records are labeled again when they are loaded.
   */
  readonly relabel: () => Promise<void>;
  /** Load the stored index; resolves once it is searchable. Crawling goes on in the background. */
  readonly start: () => Promise<void>;
  /** Resolves when no crawl is running. */
  readonly idle: () => Promise<void>;
}

export interface IndexServiceOptions {
  readonly api: Pick<Messenger, "messages" | "folders">;
  readonly store: Store;
  readonly session: SessionMarker;
  readonly index?: MessageIndex;
  /** Whether messages of a folder are indexed at all; call refilter() when it changes. */
  readonly includes?: (place: Place) => boolean;
  /** The record with what headers lack added (the account name); call relabel() when that changes. */
  readonly label?: (record: MessageRecord) => MessageRecord;
  readonly log?: Log;
  /** Where the time a crawl took is reported. */
  readonly info?: Log;
}

interface ServiceState {
  readonly state: IndexState;
  readonly progress: CrawlProgress;
  readonly doneFolders: ReadonlySet<string>;
  readonly crawling: Promise<void>;
  readonly resyncWanted: boolean;
}

export const createIndexService = ({
  api,
  store,
  session,
  index = createMessageIndex(),
  includes = () => true,
  label = (record) => record,
  log = console.warn,
  info = console.info,
}: IndexServiceOptions): IndexService => {
  const serially = createQueue();
  const changes = createEmitter<HeaderStatus>();
  const service = cell<ServiceState>({
    state: "loading",
    progress: { foldersDone: 0, foldersTotal: 0 },
    doneFolders: new Set(),
    crawling: Promise.resolve(),
    resyncWanted: false,
  });
  const change = (changed: Partial<ServiceState>): void => {
    service.update((current) => ({ ...current, ...changed }));
  };

  const status = (): HeaderStatus => ({
    state: service.get().state,
    messages: index.size(),
    ...service.get().progress,
  });
  const notify = (): void => {
    changes.emit(status());
  };

  const upsert = (all: readonly MessageRecord[]): Promise<void> =>
    serially(async () => {
      const records = all.filter(includes).map(label);
      const twins = index.twinsOf(records.filter((record) => !isCarriedOver(record.id)));
      index.upsert(records);
      index.remove(twins);
      // One transaction: an interruption cannot leave a message stored twice.
      await store.putAll(records, twins);
      notify();
    });

  const remove = (ids: readonly number[]): Promise<void> =>
    serially(async () => {
      index.remove(ids);
      await store.deleteIds(ids);
      notify();
    });

  const forEachPage = async (
    messageList: MessageList,
    fn: (page: readonly MessageHeader[]) => Promise<void>,
  ): Promise<void> => {
    for await (const page of pagesOf(api, messageList)) await fn(page);
  };

  const markFolderDone = (folderId: string): Promise<void> =>
    serially(async () => {
      const doneFolders = new Set([...service.get().doneFolders, folderId]);
      change({ doneFolders });
      await store.setMeta(DONE_FOLDERS, [...doneFolders]);
    });

  /** A folder was listed: what is left of its carried-over records is gone, and it is done. */
  const folderListed = async (folderId: string): Promise<void> => {
    const left = index.carriedOverIn(folderId);
    if (left.length) await remove(left);
    await markFolderDone(folderId);
  };

  /** Drop the carried-over records of folders that were not listed, unless listing them failed. */
  const dropCarriedOver = async (failed: ReadonlySet<string>): Promise<void> => {
    const left = index
      .carriedOverFolders()
      .filter((folderId) => !failed.has(folderId))
      .flatMap(index.carriedOverIn);
    if (left.length) await remove(left);
  };

  const runCrawl = async ({ full }: { readonly full: boolean }): Promise<void> => {
    change({ state: "indexing" });
    // The ids of the messages crawled, page by page, and the folders that could not be listed.
    const seen = cell<readonly (readonly number[])[]>([]);
    const failed = cell<ReadonlySet<string>>(new Set());
    // A full crawl drops only what was indexed before it began: mail that events
    // add meanwhile, to a folder already crawled, is not in `seen` but is current.
    const before = full ? index.idsExcept(new Set()) : [];
    const started = Date.now();
    const listed = cell(0);
    if (full) {
      change({ doneFolders: new Set() });
      await serially(() => store.setMeta(DONE_FOLDERS, []));
    }
    await crawl({
      api,
      skip: (folderId) => service.get().doneFolders.has(folderId),
      include: (folder) => includes({ accountId: folder.accountId, folder: folderPath(folder.path) }),
      onPage: async (records) => {
        seen.update((pages) => [...pages, records.map((record) => record.id)]);
        await upsert(records);
      },
      onFolderDone: async (folderId) => {
        listed.update((count) => count + 1);
        await folderListed(folderId);
      },
      onProgress: (progress) => {
        change({ progress });
        notify();
      },
      onError: (folderId, error) => {
        failed.update((ids) => new Set([...ids, folderId]));
        log(`[good-search] could not index folder ${folderId}:`, error);
      },
    });
    if (listed.get()) {
      const messages = seen.get().reduce((sum, page) => sum + page.length, 0);
      info(`[good-search] listed ${messages} messages in ${listed.get()} folders in ${Date.now() - started} ms`);
    }
    await dropCarriedOver(failed.get());
    if (!full) return;
    const crawled = new Set(seen.get().flat());
    const vanished = (id: number): boolean => {
      const record = index.get(id);
      return record !== undefined && !crawled.has(id) && !failed.get().has(record.folderId ?? "");
    };
    await remove(before.filter(vanished));
  };

  /** Crawl again, fully, as long as a resync was asked for while crawling. */
  const resyncWhileWanted = async (): Promise<void> => {
    if (!service.get().resyncWanted) return;
    change({ resyncWanted: false });
    await runCrawl({ full: true });
    await resyncWhileWanted();
  };

  /**
   * Index the folders a folder change touches, not all of them: list the
   * folders now in `added`, then drop the records left in `gone`. The messages
   * are added before the old records go, so their texts are kept. If a folder
   * cannot be listed, a full crawl follows.
   */
  const runFolderChange = async ({ gone, added }: FolderChange): Promise<void> => {
    change({ state: "indexing" });
    const seen = cell<readonly (readonly number[])[]>([]);
    const failed = cell(false);
    if (added) {
      const root = placeOfFolder(added);
      await crawl({
        api,
        include: (folder) => isUnder(placeOfFolder(folder), root) && includes(placeOfFolder(folder)),
        onPage: async (records) => {
          seen.update((pages) => [...pages, records.map((record) => record.id)]);
          await upsert(records);
        },
        onFolderDone: folderListed,
        onError: (folderId, error) => {
          failed.set(true);
          log(`[good-search] could not index folder ${folderId}:`, error);
        },
      });
    }
    if (failed.get()) {
      change({ resyncWanted: true });
      return;
    }
    if (gone) {
      const root = placeOfFolder(gone);
      const listed = new Set(seen.get().flat());
      const left = index
        .snapshot()
        .entries.filter(({ record }) => isUnder(record, root) && !listed.has(record.id))
        .map(({ record }) => record.id);
      if (left.length) await remove(left);
    }
    await forgetGoneFolders();
  };

  /** Keep only the ids of folders that still exist among the crawled ones (ids follow the path). */
  const forgetGoneFolders = async (): Promise<void> => {
    const existing = new Set((await api.folders.query({})).map((folder) => folder.id));
    await serially(async () => {
      const doneFolders = new Set([...service.get().doneFolders].filter((id) => existing.has(id)));
      if (doneFolders.size === service.get().doneFolders.size) return;
      change({ doneFolders });
      await store.setMeta(DONE_FOLDERS, [...doneFolders]);
    });
  };

  /** Run an indexing job after the ones before it, then any full crawl asked for meanwhile. */
  const startJob = (job: () => Promise<void>): Promise<void> => {
    const crawling = service
      .get()
      .crawling.then(job)
      .catch((error: unknown) => {
        log("[good-search] indexing failed:", error);
      })
      .then(resyncWhileWanted)
      .finally(() => {
        change({ state: "ready" });
        notify();
      });
    change({ crawling });
    return crawling;
  };

  const startCrawl = (options: { readonly full: boolean }): Promise<void> => startJob(() => runCrawl(options));

  const resync = (): void => {
    if (service.get().state === "indexing") change({ resyncWanted: true });
    else void startCrawl({ full: true });
  };

  const loaded = Promise.withResolvers<undefined>();
  const ready = loaded.promise;

  /** Start from scratch: forget what is stored and claim the store for this session. */
  const reset = async (): Promise<void> => {
    index.remove(index.idsExcept(new Set()));
    change({ doneFolders: new Set() });
    await store.clear();
    await session.claim();
  };

  /**
   * Store the carried-over records in place of the old ones, then claim the
   * store for this session. If that fails, the store is left unclaimed: the next
   * load carries over again, which is always safe.
   */
  const storeCarriedOver = async (records: readonly MessageRecord[]): Promise<void> => {
    try {
      await store.replaceAll(records);
      await session.claim();
    } catch (error) {
      log("[good-search] could not store the index carried over:", error);
    }
  };

  /**
   * Load the stored index. If it belongs to another session, carry its records
   * over under new ids: search them at once, store them while the crawl starts.
   */
  const loadStored = async (): Promise<void> => {
    const stored = await store.loadAll();
    if (await session.isCurrent()) {
      index.upsert(stored.map(label));
      change({ doneFolders: new Set(folderIdsFrom(await store.getMeta(DONE_FOLDERS))) });
      return;
    }
    // Without folder and Message-ID a message cannot be looked up again.
    const carried = stored
      .filter((record) => record.folderId && record.headerMessageId && includes(record))
      .map((record, i) => label({ ...record, id: -(i + 1) }));
    index.remove(index.idsExcept(new Set()));
    index.upsert(carried);
    change({ doneFolders: new Set() });
    info(`[good-search] carried over ${carried.length} messages from the last session`);
    // Queued behind this load, before any crawl or event writes.
    void serially(() => storeCarriedOver(carried));
  };

  /**
   * Load the stored index if it belongs to this session. If the store cannot be
   * read, start over rather than leave every handler waiting for a load that never ends.
   */
  const load = (): Promise<void> =>
    serially(async () => {
      try {
        await loadStored();
      } catch (error) {
        log("[good-search] could not load the stored index, rebuilding it:", error);
        await reset().catch((resetError: unknown) => {
          log("[good-search] could not clear the stored index:", resetError);
        });
      }
      notify();
    });

  /** Index what a folder change touches, after the indexing already under way. */
  const folderChanged = (folderChange: FolderChange): Promise<void> => startJob(() => runFolderChange(folderChange));

  const upsertPage = (page: readonly MessageHeader[]): Promise<void> => upsert(page.map(toRecord));

  const handlers = {
    newMail: (_folder: unknown, messageList: MessageList) => forEachPage(messageList, upsertPage),
    copied: (_original: MessageList, copied: MessageList) => forEachPage(copied, upsertPage),
    // The moved copies first: a Message-ID never has no record in between, so its text is kept.
    moved: async (original: MessageList, moved: MessageList) => {
      const kept = cell<ReadonlySet<number>>(new Set());
      await forEachPage(moved, (page) => {
        // A copy moved into a folder that is not indexed keeps nothing.
        const indexed = page.filter((header) => includes(toRecord(header)));
        kept.update((ids) => new Set([...ids, ...idsOf(indexed)]));
        return upsertPage(page);
      });
      await forEachPage(original, (page) => remove(idsOf(page).filter((id) => !kept.get().has(id))));
    },
    deleted: (messageList: MessageList) => forEachPage(messageList, (page) => remove(idsOf(page))),
    updated: (message: MessageHeader) => upsert([toRecord(message)]),
    folderCreated: (added: MailFolder) => folderChanged({ added }),
    folderRenamed: (gone: MailFolder, added: MailFolder) => folderChanged({ gone, added }),
    folderMoved: (gone: MailFolder, added: MailFolder) => folderChanged({ gone, added }),
    folderDeleted: (gone: MailFolder) => folderChanged({ gone }),
  };

  /** Run a handler once the stored index is loaded. */
  const afterLoad =
    <A extends readonly unknown[]>(handler: (...args: A) => unknown) =>
    async (...args: A): Promise<void> => {
      await ready;
      try {
        await handler(...args);
      } catch (error) {
        log("[good-search] could not apply a change:", error);
      }
    };

  /** Wait for the crawl that is running, and for any started meanwhile. */
  const idle = async (): Promise<void> => {
    const current = service.get().crawling;
    await current;
    if (current !== service.get().crawling) await idle();
  };

  return {
    index,
    status,
    subscribe: changes.subscribe,
    register() {
      const { messages, folders } = api;
      messages.onNewMailReceived.addListener(afterLoad(handlers.newMail));
      messages.onCopied.addListener(afterLoad(handlers.copied));
      messages.onMoved.addListener(afterLoad(handlers.moved));
      messages.onDeleted.addListener(afterLoad(handlers.deleted));
      messages.onUpdated.addListener(afterLoad(handlers.updated));
      folders.onCreated.addListener(afterLoad(handlers.folderCreated));
      folders.onRenamed.addListener(afterLoad(handlers.folderRenamed));
      folders.onMoved.addListener(afterLoad(handlers.folderMoved));
      folders.onDeleted.addListener(afterLoad(handlers.folderDeleted));
    },
    async refilter() {
      await ready;
      const rejected = index
        .snapshot()
        .entries.filter(({ record }) => !includes(record))
        .map(({ record }) => record.id);
      if (rejected.length) await remove(rejected);
      resync();
    },
    async forget(ids) {
      await ready;
      await remove(ids);
    },
    async locate(id) {
      await ready;
      if (!isCarriedOver(id)) return id;
      const record = index.get(id);
      if (!record?.folderId) return null;
      const { folderId, headerMessageId } = record;
      const [found] = (await api.messages.query({ folderId, headerMessageId })).messages;
      if (!found) {
        await remove([id]);
        return null;
      }
      await upsert([toRecord(found)]);
      return found.id;
    },
    async relabel() {
      await ready;
      await serially(() => {
        const relabeled = index
          .snapshot()
          .entries.map(({ record }) => [record, label(record)] as const)
          .filter(([record, labeled]) => !sameLabels(record, labeled))
          .map(([, labeled]) => labeled);
        index.upsert(relabeled);
        if (relabeled.length) notify();
      });
    },
    async start() {
      await load();
      loaded.resolve(undefined);
      void startCrawl({ full: false });
    },
    idle,
  };
};
