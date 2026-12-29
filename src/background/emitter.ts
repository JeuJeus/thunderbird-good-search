// SPDX-License-Identifier: AGPL-3.0-or-later

import { cell } from "../core/cell.ts";

export interface Emitter<T> {
  /** Add a listener; returns the function that removes it again. */
  readonly subscribe: (fn: (value: T) => void) => () => void;
  readonly emit: (value: T) => void;
}

/** A minimal event emitter. */
export const createEmitter = <T>(): Emitter<T> => {
  const listeners = cell<ReadonlySet<(value: T) => void>>(new Set());
  return {
    subscribe(fn) {
      listeners.update((all) => new Set([...all, fn]));
      return () => {
        listeners.update((all) => new Set([...all].filter((listener) => listener !== fn)));
      };
    },
    emit: (value) => {
      listeners.get().forEach((fn) => {
        fn(value);
      });
    },
  };
};
