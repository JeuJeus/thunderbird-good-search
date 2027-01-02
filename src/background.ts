// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Background entry point: wires Thunderbird's APIs into the index service.
// Event listeners must be registered synchronously on every (re)start of this
// event page, so everything here runs at the top level.

import { cell } from "./core/cell.ts";
import { SETTINGS_KEY, normalizeSettings, sameExclusions, isSearched, isTextRead } from "./core/settings.ts";
import { createIndexService } from "./background/service.ts";
import { createBodyService } from "./background/body-service.ts";
import { createPdfReader, spawnPdfWorker } from "./background/pdf-text.ts";
import { createSearchEndpoint, STATUS_THROTTLE_MS } from "./background/endpoint.ts";
import { createIdbStore, createSessionMarker } from "./background/store.ts";
import { openMessage, parseOpenRequest, messageExists, type OpenRequest } from "./background/open.ts";
import { createOverlay } from "./background/overlay.ts";
import { createLabeler } from "./background/labels.ts";
import { createButton } from "./background/button.ts";
import { messengerApi, type MessageSender } from "./thunderbird.ts";

const api = messengerApi();

// The user's settings (options page) decide which folders are indexed and read.
const settings = cell(normalizeSettings());
const settingsLoaded = api.storage.local
  .get(SETTINGS_KEY)
  .then((stored) => {
    settings.set(normalizeSettings(stored[SETTINGS_KEY]));
  })
  .catch((error: unknown) => {
    console.warn("[good-search] could not load the settings:", error);
  });

// Account names, tag names and Trash/Junk folders, added to every record.
const labeler = createLabeler({ api });
const labelsLoaded = labeler.load();

const store = createIdbStore();
const service = createIndexService({
  api,
  store,
  session: createSessionMarker(api.storage.session),
  includes: (record) => isSearched(settings.get(), record),
  label: labeler.label,
});
service.register();
const ready = Promise.all([settingsLoaded, labelsLoaded]).then(() => service.start());

// Message text: indexed in the background once the header index is loaded.
const bodies = createBodyService({
  api,
  store,
  headers: service,
  readsText: (record) => isTextRead(settings.get(), record),
  pdf: createPdfReader({ spawn: spawnPdfWorker(api.runtime.getURL) }),
});
const bodiesStarted = ready.then(() => bodies.start());

// Indexing progress on the toolbar button.
const button = createButton({ api, status: () => ({ ...service.status(), text: bodies.status() }) });
service.subscribe(button.update);
bodies.subscribe(button.update);
void button.flush();

api.storage.onChanged.addListener(async (changes, area) => {
  const changed = changes[SETTINGS_KEY];
  if (area !== "local" || !changed) return;
  const previous = settings.get();
  settings.set(normalizeSettings(changed.newValue));
  // Other settings (the open mode) do not touch the index.
  if (sameExclusions(previous, settings.get())) return;
  await ready;
  await service.refilter();
  await bodiesStarted;
  await bodies.refilter();
});

const { accounts, folders, messages } = api;
[
  messages.tags.onCreated,
  messages.tags.onUpdated,
  messages.tags.onDeleted,
  accounts.onCreated,
  accounts.onUpdated,
  accounts.onDeleted,
  folders.onCreated,
  folders.onRenamed,
  folders.onMoved,
  folders.onDeleted,
].forEach((event) => {
  event.addListener(async () => {
    await labeler.load();
    await service.relabel();
  });
});

const endpoint = createSearchEndpoint({ service, bodies, ready, statusThrottleMs: STATUS_THROTTLE_MS });

const overlay = createOverlay({ api, url: api.runtime.getURL("popup/popup.html") });
overlay.register();

api.action.onClicked.addListener(() => overlay.toggle());
api.commands.onCommand.addListener((command) => (command === "open-search" ? overlay.toggle() : undefined));

// Only this extension's own pages talk to the background; ignore anyone else.
const isOwn = (sender: MessageSender | undefined): boolean => sender?.id === api.runtime.id;

api.runtime.onConnect.addListener((port) => {
  if (port.name === "search" && isOwn(port.sender)) endpoint.connect(port);
});

/**
 * Run `work` once the reply to the popup's message is on its way. Closing the
 * popup before that leaves the reply nowhere to go, which Thunderbird logs as
 * "Promise rejected after context unloaded".
 */
const afterReply = (work: () => Promise<unknown>): void => {
  setTimeout(() => {
    work().catch((error: unknown) => {
      console.warn("[good-search] could not finish the popup's request:", error);
    });
  });
};

/**
 * Open a message from the popup: close the popup, then open the message in the
 * window below. A message that is gone is dropped from the index instead, and
 * the popup, still open, is told so: `{gone: true}`. A record carried over from
 * an earlier session is looked up first (see IndexService.locate).
 */
const openRequested = async ({
  id: requested,
  mode,
}: OpenRequest): Promise<{ readonly gone?: true; readonly opened?: true }> => {
  const id = await service.locate(requested);
  if (id === null) return { gone: true };
  if (!(await messageExists(api, id))) {
    await service.forget([id]);
    return { gone: true };
  }
  const windowId = overlay.parentWindowId();
  afterReply(async () => {
    await overlay.close();
    await openMessage(api, id, mode, windowId);
  });
  return { opened: true };
};

/** Close the popup at its request, after answering it (see afterReply). */
const closeRequested = (): Promise<{ readonly closed: true }> => {
  afterReply(() => overlay.close());
  return Promise.resolve({ closed: true });
};

const isClose = (message: unknown): boolean =>
  typeof message === "object" && message !== null && (message as { readonly type?: unknown }).type === "close";

api.runtime.onMessage.addListener((message, sender) => {
  if (!isOwn(sender)) return undefined;
  const request = parseOpenRequest(message);
  if (request) return openRequested(request);
  return isClose(message) ? closeRequested() : undefined;
});
