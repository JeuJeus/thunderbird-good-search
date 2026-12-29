// SPDX-License-Identifier: AGPL-3.0-or-later

/** Collects what a test sees happen, in order. */
export interface Recorder<T> {
  readonly add: (item: T) => void;
  readonly all: () => readonly T[];
}

export const recorder = <T>(): Recorder<T> => {
  const items: T[] = [];
  return {
    add: (item) => {
      items.push(item);
    },
    all: () => [...items],
  };
};
