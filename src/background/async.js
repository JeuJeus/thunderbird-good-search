// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small helpers for timing and ordering async work.

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `promise`, or a rejection once `ms` have passed without an answer. The work itself is not cancelled. */
export const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/** Run `fn` over `items`, at most `limit` at a time; resolves to the results in order. */
export const mapLimit = async (items, limit, fn) => {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/** Call `fn` at most every `ms`, with the latest arguments; `cancel()` drops a pending call. */
export const throttle = (fn, ms) => {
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

/** A queue running async jobs one after another, in the order they were added; a failed job does not stop it. */
export const createQueue = () => {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
};
