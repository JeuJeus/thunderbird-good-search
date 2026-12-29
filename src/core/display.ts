// SPDX-License-Identifier: AGPL-3.0-or-later

import { memoize } from "./memo.ts";
import type { Place } from "./record.ts";
import { DAY_MS } from "./time.ts";

/** Some text and the positions in it to highlight. */
export interface Highlighted {
  readonly text: string;
  readonly positions: readonly number[];
}

/** A run of characters that are all highlighted, or all not. */
export interface Run {
  readonly text: string;
  readonly match: boolean;
}

/**
 * Split `text` into runs of highlighted and plain characters. Runs for every
 * field of every shown row, so it works from the highlighted positions alone:
 * runs start at 0, and wherever highlighting turns on or off.
 */
export const segments = (text: string, positions: readonly number[] = []): readonly Run[] => {
  const marked = new Set(positions.filter((position) => position >= 0 && position < text.length));
  if (marked.size === 0) return text ? [{ text, match: false }] : [];
  const sorted = [...marked].sort((a, b) => a - b);
  const onAt = sorted.filter((position) => !marked.has(position - 1));
  const offAt = sorted.filter((position) => !marked.has(position + 1)).map((position) => position + 1);
  // Highlights alternate with the plain text between them: [plain, on, plain, on, …, plain].
  const runs = onAt.flatMap((on, k) => [
    { text: text.slice(offAt[k - 1] ?? 0, on), match: false },
    { text: text.slice(on, offAt[k]), match: true },
  ]);
  return [...runs, { text: text.slice(offAt.at(-1)), match: false }].filter((run) => run.text);
};

/** Positions from `start` (inclusive) to `end` (exclusive), moved to count from `start`. */
const within = (positions: readonly number[], start: number, end: number): readonly number[] =>
  positions.filter((position) => position >= start && position < end).map((position) => position - start);

/**
 * Split a record's place ("Account/INBOX", see record.ts placeOf) and the highlight
 * positions in it into the account name and the folder path.
 */
export const displayPlace = (
  { account, folder }: Place,
  positions: readonly number[] = [],
): { readonly account: Highlighted; readonly folder: Highlighted } => {
  const offset = account ? account.length + 1 : 0;
  return {
    account: { text: account ?? "", positions: positions.filter((position) => position < offset - 1) },
    folder: { text: folder, positions: within(positions, offset, Infinity) },
  };
};

/** Split highlight positions in a record's tag text (record.ts tagTextOf) between its tag names. */
export const displayTags = (
  names: readonly string[] = [],
  positions: readonly number[] = [],
  separator = ", ",
): readonly Highlighted[] =>
  names.map((name, i) => {
    const start = names.slice(0, i).reduce((offset, before) => offset + before.length + separator.length, 0);
    return { text: name, positions: within(positions, start, start + name.length) };
  });

// Colors that tell accounts apart, readable in light and dark mode; the most distinct first.
export const ACCOUNT_COLORS = [
  "#0a84ff",
  "#f76b15",
  "#30a46c",
  "#8e4ec6",
  "#e5484d",
  "#12a594",
  "#d6409f",
  "#c99400",
] as const;

/** Map of account id to color, by the accounts' order in the folder pane. */
export const accountColors = (accounts: readonly { readonly id: string }[]): ReadonlyMap<string, string> =>
  new Map(accounts.map((account, i) => [account.id, ACCOUNT_COLORS[i % ACCOUNT_COLORS.length] ?? ACCOUNT_COLORS[0]]));

/**
 * Where the display name of `Name <address>` ends: the `<` that opens the final
 * `<…>`, if the author ends with one; else -1. String scans, no regex backtracking.
 */
const addressStart = (author: string): number => {
  const end = author.trimEnd().length - 1;
  if (end < 0 || author.charAt(end) !== ">") return -1;
  const open = author.indexOf("<", author.lastIndexOf(">", end - 1) + 1);
  return open < end ? open : -1;
};

/**
 * The part of an author to show: the display name, unless a highlight falls
 * outside of it. Positions are shifted to the returned text.
 */
export const displayAuthor = (author: string, positions: readonly number[] = []): Highlighted => {
  const full = { text: author, positions };
  const open = addressStart(author);
  if (open < 0) return full;
  const rawName = author.slice(0, open).trim();
  if (!rawName) return full;
  const quoted = rawName.length > 1 && rawName.startsWith('"') && rawName.endsWith('"');
  const name = quoted ? rawName.slice(1, -1) : rawName;
  const start = author.indexOf(rawName) + (quoted ? 1 : 0);
  const end = start + name.length;
  if (!name || positions.some((position) => position < start || position >= end)) return full;
  return { text: name, positions: positions.map((position) => position - start) };
};

/** Mail from up to this many days ago shows its weekday: with 7, last week's Tuesday would read like today's week. */
const WEEKDAY_DAYS = 6;

const FORMATS = {
  day: { year: "numeric", month: "numeric", day: "numeric" },
  year: { year: "numeric" },
  time: { hour: "2-digit", minute: "2-digit" },
  weekday: { weekday: "short" },
  dayAndMonth: { day: "numeric", month: "short" },
  fullDate: { day: "numeric", month: "short", year: "numeric" },
  dateTime: { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" },
} as const satisfies Readonly<Record<string, Intl.DateTimeFormatOptions>>;

type Format = keyof typeof FORMATS;

export interface DateFormatOptions {
  readonly locale?: string | undefined;
  readonly timeZone?: string | undefined;
}

// Creating a DateTimeFormat is expensive and every result row needs several:
// they are kept per format, locale and time zone.
const formatterFor = memoize((key: string): Intl.DateTimeFormat => {
  const [format = "day", locale = "", timeZone = ""] = key.split("|");
  return new Intl.DateTimeFormat(locale || undefined, {
    ...(timeZone ? { timeZone } : {}),
    ...FORMATS[format as Format],
  });
});
const formatterOf = (format: Format, { locale, timeZone }: DateFormatOptions): Intl.DateTimeFormat =>
  formatterFor(`${format}|${locale ?? ""}|${timeZone ?? ""}`);

/** Compact date for a result row: time today, weekday this week, else day and month (and year). */
export const formatDate = (date: number, now: number, options: DateFormatOptions = {}): string => {
  if (!date) return "";
  const format = (name: Format): string => formatterOf(name, options).format(date);
  const sameIn = (name: Format): boolean => format(name) === formatterOf(name, options).format(now);

  if (sameIn("day")) return format("time");
  if (date <= now && now - date < WEEKDAY_DAYS * DAY_MS) return format("weekday");
  if (sameIn("year")) return format("dayAndMonth");
  return format("fullDate");
};

/** Date and time in full, for the preview: "3 Mar 2026, 14:05". */
export const formatDateTime = (date: number, options: DateFormatOptions = {}): string =>
  date ? formatterOf("dateTime", options).format(date) : "";
