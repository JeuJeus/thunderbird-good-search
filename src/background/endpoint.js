// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background side of the popup's search port.
//   popup -> {type: "search", query, seq, limit?}  (limit: 1..MAX_LIMIT, default 50)
//   bg    -> {type: "results", seq, query, total, results, status}
//   bg    -> {type: "status", status}            (while indexing)
// A result is {record, highlights, snippet?}: `snippet` ({text, positions}) is
// there when terms matched in the message text. `status` carries the text
// index's progress as `status.text` ({state, done, total}).

import { createSearchSession } from "../core/session.js";

export const STATUS_THROTTLE_MS = 250;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;
/** Longer queries are cut: nobody types them, and matching cost grows with their length. */
export const MAX_QUERY_LENGTH = 1000;

/** The query and result limit of a search request, with malformed or out-of-range values replaced. */
export const searchRequest = (message) => ({
  query: typeof message.query === "string" ? message.query.slice(0, MAX_QUERY_LENGTH) : "",
  limit: Number.isInteger(message.limit) ? Math.min(MAX_LIMIT, Math.max(1, message.limit)) : DEFAULT_LIMIT,
});

/** Call `fn` at most every `ms`; `cancel()` drops a pending call. */
const throttle = (fn, ms) => {
  let timer = null;
  let lastArgs;
  const throttled = (...args) => {
    lastArgs = args;
    timer ??= setTimeout(() => {
      timer = null;
      fn(...lastArgs);
    }, ms);
  };
  throttled.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return throttled;
};

/** `bodies` (background/body-service.js) is optional: without it, only headers are searched. */
export const createSearchEndpoint = ({ service, bodies = null, ready, statusThrottleMs = 0 }) => ({
  connect(port) {
    const session = createSearchSession();
    const status = () => (bodies ? { ...service.status(), text: bodies.status() } : service.status());
    // Searches are answered asynchronously, so the popup may be gone by then.
    let connected = true;
    const post = (message) => connected && port.postMessage(message);
    const sendStatus = () => post({ type: "status", status: status() });
    const send = statusThrottleMs ? throttle(sendStatus, statusThrottleMs) : sendStatus;
    const unsubscribe = [service.subscribe(send), bodies?.subscribe(send)];
    port.onDisconnect.addListener(() => {
      connected = false;
      send.cancel?.();
      unsubscribe.forEach((fn) => fn?.());
    });

    port.onMessage.addListener(async (message) => {
      if (message?.type !== "search") return;
      await ready;
      const { query, limit } = searchRequest(message);
      const { total, results } = session.search(service.index.snapshot(), query, { limit, body: bodies?.index });
      const snippets = bodies ? await bodies.snippets(results).catch(() => new Map()) : new Map();
      post({
        type: "results",
        seq: message.seq,
        query,
        total,
        results: results.map(({ record, highlights }) => ({
          record,
          highlights,
          ...(snippets.has(record.id) ? { snippet: snippets.get(record.id) } : {}),
        })),
        status: status(),
      });
    });
  },
});
