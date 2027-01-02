// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small helpers for timing and ordering async work.

import { cell } from "../core/cell.ts";

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Whether `error` is the rejection of withTimeout(). */
export const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === "TimeoutError";

/**
 * `promise`, or a rejection once `ms` have passed without an answer (an Error
 * named "TimeoutError", see isTimeout). The work itself is not cancelled.
 */
export const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
  const timer = cell<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timeout = new Promise<never>((_, reject) => {
    timer.set(
      setTimeout(() => {
        reject(Object.assign(new Error(`no answer after ${ms} ms`), { name: "TimeoutError" }));
      }, ms),
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer.get());
  });
};

/**
 * `promise`, or a rejection with the reason of `signal` once it aborts,
 * whichever comes first. The work itself is not cancelled.
 */
export const abortable = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => {
      reject(signal.reason as Error);
    };
    if (signal.aborted) aborted();
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", aborted);
    });
  });
};

/** Run `fn` over `items`, at most `limit` at a time; resolves to the results in order. */
export const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<readonly R[]> => {
  const next = cell(0);
  const results = cell<ReadonlyMap<number, R>>(new Map());
  const worker = async (): Promise<void> => {
    while (next.get() < items.length) {
      const i = next.get();
      next.set(i + 1);
      const result = await fn(items[i] as T);
      results.update((done) => new Map([...done, [i, result]]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return items.map((_, i) => results.get().get(i) as R);
};

/** `call` runs a function at most every `ms`, with the latest arguments; `cancel()` drops a pending call. */
export interface Throttled<A extends readonly unknown[]> {
  readonly call: (...args: A) => void;
  readonly cancel: () => void;
}

/** Call `fn` at most every `ms`, with the latest arguments. */
export const throttle = <A extends readonly unknown[]>(fn: (...args: A) => void, ms: number): Throttled<A> => {
  const timer = cell<ReturnType<typeof setTimeout> | null>(null);
  const lastArgs = cell<A | null>(null);
  const call = (...args: A): void => {
    lastArgs.set(args);
    if (timer.get() !== null) return;
    timer.set(
      setTimeout(() => {
        timer.set(null);
        const latest = lastArgs.get();
        if (latest) fn(...latest);
      }, ms),
    );
  };
  const cancel = (): void => {
    const pending = timer.get();
    if (pending !== null) clearTimeout(pending);
    timer.set(null);
  };
  return { call, cancel };
};

/** A queue running async jobs one after another, in the order they were added; a failed job does not stop it. */
export const createQueue = (): (<T>(job: () => T | Promise<T>) => Promise<T>) => {
  const tail = cell<Promise<unknown>>(Promise.resolve());
  return <T>(job: () => T | Promise<T>): Promise<T> => {
    const run = tail.get().then(job);
    tail.set(run.catch(() => undefined));
    return run;
  };
};
