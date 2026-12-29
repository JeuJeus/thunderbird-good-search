// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Background entry point: wires Thunderbird's APIs into the index service.
// Event listeners must be registered synchronously on every (re)start of this
// event page, so everything here runs at the top level.

import { createIndexService } from "./background/service.js";
import { createBodyService } from "./background/body-service.js";
import { createSearchEndpoint, STATUS_THROTTLE_MS } from "./background/endpoint.js";
import { createIdbStore, createSessionMarker } from "./background/store.js";
import { openMessage, parseOpenRequest, messageExists } from "./background/open.js";
import { createOverlay } from "./background/overlay.js";
import { createLabeler } from "./background/labels.js";
import { createButton } from "./background/button.js";
import { SETTINGS_KEY, normalizeSettings, sameExclusions, isSearched, isTextRead } from "./core/settings.js";

const api = globalThis.messenger ?? globalThis.browser;

// The user's settings (options page) decide which folders are indexed and read.
let settings = normalizeSettings();
const settingsLoaded = api.storage.local
  .get(SETTINGS_KEY)
  .then((stored) => (settings = normalizeSettings(stored[SETTINGS_KEY])))
  .catch((error) => console.warn("[good-search] could not load the settings:", error));

// Account names, tag names and Trash/Junk folders, added to every record.
const labeler = createLabeler({ api });
const labelsLoaded = labeler.load();

const store = createIdbStore();
const service = createIndexService({
  api,
  store,
  session: createSessionMarker(api.storage.session),
  includes: (record) => isSearched(settings, record),
  label: labeler.label,
});
service.register();
const ready = Promise.all([settingsLoaded, labelsLoaded]).then(() => service.start());

// Message text: indexed in the background once the header index is loaded.
const bodies = createBodyService({ api, store, headers: service, readsText: (record) => isTextRead(settings, record) });
const bodiesStarted = ready.then(() => bodies.start());

// Indexing progress on the toolbar button.
const button = createButton({ api, status: () => ({ ...service.status(), text: bodies.status() }) });
service.subscribe(button.update);
bodies.subscribe(button.update);
button.flush();

api.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !(SETTINGS_KEY in changes)) return;
  const previous = settings;
  settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
  // Other settings (the open mode) do not touch the index.
  if (sameExclusions(previous, settings)) return;
  await ready;
  await service.refilter();
  await bodiesStarted;
  await bodies.refilter();
});

const { accounts, folders, messages } = api;
for (const event of [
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
]) {
  event.addListener(async () => {
    await labeler.load();
    await service.relabel();
  });
}

const endpoint = createSearchEndpoint({ service, bodies, ready, statusThrottleMs: STATUS_THROTTLE_MS });

const overlay = createOverlay({ api, url: api.runtime.getURL("popup/popup.html") });
overlay.register();

api.action.onClicked.addListener(() => overlay.toggle());
api.commands.onCommand.addListener((command) => {
  if (command === "open-search") overlay.toggle();
});

// Only this extension's own pages talk to the background; ignore anyone else.
const isOwn = (sender) => sender?.id === api.runtime.id;

api.runtime.onConnect.addListener((port) => {
  if (port.name === "search" && isOwn(port.sender)) endpoint.connect(port);
});

/**
 * Open a message from the popup: close the popup, then open the message in the
 * window below. A message that is gone is dropped from the index instead, and
 * the popup, still open, is told so: `{gone: true}`.
 */
const openRequested = async ({ id, mode }) => {
  if (!(await messageExists(api, id))) {
    await service.forget([id]);
    return { gone: true };
  }
  const windowId = overlay.parentWindowId();
  await overlay.close();
  await openMessage(api, id, mode, windowId);
  return { opened: true };
};

api.runtime.onMessage.addListener((message, sender) => {
  if (!isOwn(sender)) return undefined;
  const request = parseOpenRequest(message);
  if (request) return openRequested(request);
  if (message?.type === "close") return overlay.close();
  return undefined;
});
