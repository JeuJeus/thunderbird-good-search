// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background side of the popup's search port.
//   popup -> {type: "search", query, seq, limit?}
//   bg    -> {type: "results", seq, total, results, status}
//   bg    -> {type: "status", status}            (while indexing)

import { createSearchSession } from "../core/session.js";

const STATUS_THROTTLE_MS = 250;

const throttle = (fn, ms) => {
  let timer = null;
  let lastArgs;
  return (...args) => {
    lastArgs = args;
    timer ??= setTimeout(() => {
      timer = null;
      fn(...lastArgs);
    }, ms);
  };
};

export const createSearchEndpoint = ({ service, ready, statusThrottleMs = 0 }) => ({
  connect(port) {
    const session = createSearchSession();
    const sendStatus = (status) => port.postMessage({ type: "status", status });
    const unsubscribe = service.subscribe(statusThrottleMs ? throttle(sendStatus, statusThrottleMs) : sendStatus);
    port.onDisconnect.addListener(unsubscribe);

    port.onMessage.addListener(async (message) => {
      if (message?.type !== "search") return;
      await ready;
      const { total, results } = session.search(service.index.snapshot(), message.query ?? "", {
        limit: message.limit ?? 50,
      });
      port.postMessage({
        type: "results",
        seq: message.seq,
        total,
        results: results.map(({ record, highlights }) => ({ record, highlights })),
        status: service.status(),
      });
    });
  },
});

export { STATUS_THROTTLE_MS };
