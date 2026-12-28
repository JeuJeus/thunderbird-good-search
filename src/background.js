// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Background entry point: wires Thunderbird's APIs into the index service.
// Event listeners must be registered synchronously on every (re)start of this
// event page, so everything here runs at the top level.

import { createIndexService } from "./background/service.js";
import { createSearchEndpoint, STATUS_THROTTLE_MS } from "./background/endpoint.js";
import { createIdbStore, createSessionMarker } from "./background/store.js";
import { openMessage } from "./background/open.js";
import { createOverlay } from "./background/overlay.js";

const api = globalThis.messenger ?? globalThis.browser;

const service = createIndexService({
  api,
  store: createIdbStore(),
  session: createSessionMarker(api.storage.session),
});
service.register();
const ready = service.start();

const endpoint = createSearchEndpoint({ service, ready, statusThrottleMs: STATUS_THROTTLE_MS });

const overlay = createOverlay({ api, url: api.runtime.getURL("popup/popup.html") });
overlay.register();

api.action.onClicked.addListener(() => overlay.toggle());
api.commands.onCommand.addListener((command) => {
  if (command === "open-search") overlay.toggle();
});

api.runtime.onConnect.addListener((port) => {
  if (port.name === "search") endpoint.connect(port);
});

api.runtime.onMessage.addListener((message) => {
  if (message?.type === "open") {
    const windowId = overlay.parentWindowId();
    return overlay.close().then(() => openMessage(api, message.id, message.mode, windowId));
  }
  if (message?.type === "close") return overlay.close();
  return undefined;
});
