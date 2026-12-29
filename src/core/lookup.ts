// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * `table[key]` if the table has that key of its own, else undefined. Typed
 * input like "constructor:" must not find what every object inherits.
 */
export const lookup = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;
