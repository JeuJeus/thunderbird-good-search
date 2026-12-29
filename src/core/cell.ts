// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A cell holds a value that is replaced over time, such as a service's state or
// the popup's selection. Everything else is immutable: a cell is how code says
// "this changes" without reassigning variables (see eslint.config.ts).

export interface Cell<T> {
  readonly get: () => T;
  readonly set: (value: T) => void;
  /** Replace the value by `change(value)`. */
  readonly update: (change: (value: T) => T) => void;
}

export const cell = <T>(initial: T): Cell<T> => {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
    update: (change) => {
      value = change(value);
    },
  };
};
