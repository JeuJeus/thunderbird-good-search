// SPDX-License-Identifier: AGPL-3.0-or-later

/** A minimal event emitter: subscribe() returns the matching unsubscribe function. */
export const createEmitter = () => {
  const listeners = new Set();
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit: (value) => listeners.forEach((fn) => fn(value)),
  };
};
