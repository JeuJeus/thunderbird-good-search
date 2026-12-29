// SPDX-License-Identifier: AGPL-3.0-or-later

export const DAY_MS = 86_400_000;

/**
 * How much a message dated `date` still counts at `now`: 1 when new, halving
 * every `halfLifeDays`. Future dates count as new.
 */
export const recency = (date: number, now: number, halfLifeDays: number): number =>
  2 ** (-Math.max(0, (now - date) / DAY_MS) / halfLifeDays);
