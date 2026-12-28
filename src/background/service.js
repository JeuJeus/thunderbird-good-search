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

const DONE_FOLDERS = "doneFolders";

/** Runs async jobs one after another, in the order they were added. */
const createQueue = () => {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
};

const idsOf = (headers) => headers.map((h) => h.id);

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
        records.forEach((r) => seen.add(r.id));
        await upsert(records);
      },
      onFolderDone: markFolderDone,
      onProgress: (p) => {
        progress = p;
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

  const load = () =>
    serially(async () => {
      if (await session.isCurrent()) {
        index.upsert((await store.loadAll()).map(label));
        doneFolders = new Set((await store.getMeta(DONE_FOLDERS)) ?? []);
      } else {
        await store.clear();
        await session.claim();
      }
      notify();
    });

  const handlers = {
    newMail: (_folder, messageList) => forEachPage(messageList, (page) => upsert(page.map(toRecord))),
    copied: (_original, copied) => forEachPage(copied, (page) => upsert(page.map(toRecord))),
    moved: async (original, moved) => {
      await forEachPage(original, (page) => remove(idsOf(page)));
      await forEachPage(moved, (page) => upsert(page.map(toRecord)));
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
    /** Apply a change of `label` to every indexed message. */
    async relabel() {
      await ready;
      await upsert(index.snapshot().entries.map(({ record }) => record));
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
