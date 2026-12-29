// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps the search index complete and current: loads it, crawls what is missing,
// follows Thunderbird's change events, and persists everything to `store` so the
// index survives the background page being suspended.
//
// Thunderbird's message ids are only valid for one session. `session` tells
// whether the stored index belongs to the current session; if not, it is
// discarded and rebuilt.

import { crawl, pagesOf } from "./indexer.js";
import { createMessageIndex } from "./message-index.js";
import { createEmitter } from "./emitter.js";
import { folderPath, toRecord } from "../core/record.js";
import { createQueue } from "./async.js";

const DONE_FOLDERS = "doneFolders";

const idsOf = (headers) => headers.map((header) => header.id);

const sameValue = (a, b) =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]));

/** Whether `labeled` adds nothing to `record` that it does not have already. */
const sameLabels = (record, labeled) => Object.keys(labeled).every((key) => sameValue(record[key], labeled[key]));

/**
 * `includes({accountId, folder})` tells whether messages of a folder (path
 * without leading slash) are indexed at all; call refilter() when it changes.
 * `label(record)` returns the record with what headers lack added (the account
 * name); call relabel() when that changes.
 */
export const createIndexService = ({
  api,
  store,
  session,
  index = createMessageIndex(),
  includes = () => true,
  label = (record) => record,
  log = console.warn,
}) => {
  const serially = createQueue();
  const changes = createEmitter();
  let state = "loading";
  let progress = { foldersDone: 0, foldersTotal: 0 };
  let doneFolders = new Set();
  let crawling = Promise.resolve();
  let resyncWanted = false;

  const status = () => ({ state, messages: index.size(), ...progress });
  const notify = () => changes.emit(status());

  const upsert = (all) =>
    serially(async () => {
      const records = all.filter(includes).map(label);
      index.upsert(records);
      await store.putAll(records);
      notify();
    });

  const remove = (ids) =>
    serially(async () => {
      index.remove(ids);
      await store.deleteIds(ids);
      notify();
    });

  const forEachPage = async (messageList, fn) => {
    for await (const page of pagesOf(api, messageList)) await fn(page);
  };

  const markFolderDone = (folderId) =>
    serially(async () => {
      doneFolders.add(folderId);
      await store.setMeta(DONE_FOLDERS, [...doneFolders]);
    });

  const runCrawl = async ({ full }) => {
    state = "indexing";
    const seen = new Set();
    if (full) {
      doneFolders = new Set();
      await serially(() => store.setMeta(DONE_FOLDERS, []));
    }
    await crawl({
      api,
      skip: (folderId) => doneFolders.has(folderId),
      include: (folder) => includes({ accountId: folder.accountId, folder: folderPath(folder.path) }),
      onPage: async (records) => {
        records.forEach((record) => seen.add(record.id));
        await upsert(records);
      },
      onFolderDone: markFolderDone,
      onProgress: (crawled) => {
        progress = crawled;
        notify();
      },
      onError: (folderId, error) => log(`[good-search] could not index folder ${folderId}:`, error),
    });
    if (full) await remove(index.idsExcept(seen));
  };

  const startCrawl = (options) => {
    crawling = crawling
      .then(() => runCrawl(options))
      .catch((error) => log("[good-search] indexing failed:", error))
      .then(async () => {
        while (resyncWanted) {
          resyncWanted = false;
          await runCrawl({ full: true });
        }
      })
      .finally(() => {
        state = "ready";
        notify();
      });
    return crawling;
  };

  const resync = () => {
    if (state === "indexing") resyncWanted = true;
    else startCrawl({ full: true });
  };

  let loaded;
  const ready = new Promise((resolve) => (loaded = resolve));

  /** Start from scratch: forget what is stored and claim the store for this session. */
  const reset = async () => {
    index.remove(index.idsExcept(new Set()));
    doneFolders = new Set();
    await store.clear();
    await session.claim();
  };

  /**
   * Load the stored index if it belongs to this session. If the store cannot be
   * read, start over rather than leave every handler waiting for a load that never ends.
   */
  const load = () =>
    serially(async () => {
      try {
        if (!(await session.isCurrent())) await reset();
        else {
          index.upsert((await store.loadAll()).map(label));
          doneFolders = new Set((await store.getMeta(DONE_FOLDERS)) ?? []);
        }
      } catch (error) {
        log("[good-search] could not load the stored index, rebuilding it:", error);
        await reset().catch((resetError) => log("[good-search] could not clear the stored index:", resetError));
      }
      notify();
    });

  const handlers = {
    newMail: (_folder, messageList) => forEachPage(messageList, (page) => upsert(page.map(toRecord))),
    copied: (_original, copied) => forEachPage(copied, (page) => upsert(page.map(toRecord))),
    // The moved copies first: a Message-ID never has no record in between, so its text is kept.
    moved: async (original, moved) => {
      const kept = new Set();
      await forEachPage(moved, (page) => {
        idsOf(page).forEach((id) => kept.add(id));
        return upsert(page.map(toRecord));
      });
      await forEachPage(original, (page) => remove(idsOf(page).filter((id) => !kept.has(id))));
    },
    deleted: (messageList) => forEachPage(messageList, (page) => remove(idsOf(page))),
    updated: (message) => upsert([toRecord(message)]),
    foldersChanged: () => resync(),
  };

  /** Run a handler once the stored index is loaded. */
  const afterLoad =
    (handler) =>
    async (...args) => {
      await ready;
      try {
        await handler(...args);
      } catch (error) {
        log("[good-search] could not apply a change:", error);
      }
    };

  return {
    index,
    status,
    subscribe: changes.subscribe,
    /** Register event listeners. Call synchronously at the top level of the background script. */
    register() {
      const { messages, folders } = api;
      messages.onNewMailReceived.addListener(afterLoad(handlers.newMail));
      messages.onCopied.addListener(afterLoad(handlers.copied));
      messages.onMoved.addListener(afterLoad(handlers.moved));
      messages.onDeleted.addListener(afterLoad(handlers.deleted));
      messages.onUpdated.addListener(afterLoad(handlers.updated));
      for (const event of [folders.onCreated, folders.onRenamed, folders.onMoved, folders.onDeleted]) {
        event.addListener(afterLoad(handlers.foldersChanged));
      }
    },
    /**
     * Apply a change of `includes`: drop the messages it now rejects right away,
     * then crawl everything again to pick up the ones it now accepts.
     */
    async refilter() {
      await ready;
      const rejected = index
        .snapshot()
        .entries.filter(({ record }) => !includes(record))
        .map(({ record }) => record.id);
      if (rejected.length) await remove(rejected);
      resync();
    },
    /** Drop messages that turned out to be gone (see open.js messageExists). */
    async forget(ids) {
      await ready;
      await remove(ids);
    },
    /**
     * Apply a change of `label` to the indexed messages it changes. In memory
     * only: stored records are labeled again when they are loaded.
     */
    async relabel() {
      await ready;
      await serially(() => {
        const relabeled = index
          .snapshot()
          .entries.map(({ record }) => [record, label(record)])
          .filter(([record, labeled]) => !sameLabels(record, labeled))
          .map(([, labeled]) => labeled);
        index.upsert(relabeled);
        if (relabeled.length) notify();
      });
    },
    /** Load the stored index; resolves once it is searchable. Crawling goes on in the background. */
    async start() {
      await load();
      loaded();
      startCrawl({ full: false });
    },
    /** Resolves when no crawl is running. */
    async idle() {
      let current;
      do {
        current = crawling;
        await current;
      } while (current !== crawling);
    },
  };
};
