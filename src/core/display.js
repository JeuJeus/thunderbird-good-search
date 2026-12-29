// SPDX-License-Identifier: AGPL-3.0-or-later

import { DAY_MS } from "./time.js";

/** Split `text` into runs of highlighted and plain characters. */
export const segments = (text, positions = []) => {
  const marked = new Set(positions);
  const runs = [];
  for (let i = 0; i < text.length; i++) {
    const match = marked.has(i);
    const last = runs.at(-1);
    if (last && last.match === match) last.text += text[i];
    else runs.push({ text: text[i], match });
  }
  return runs;
};

/**
 * Split a record's place ("Account/INBOX", see record.js placeOf) and the highlight
 * positions in it into the account name and the folder path.
 */
export const displayPlace = ({ account, folder }, positions = []) => {
  const offset = account ? account.length + 1 : 0;
  return {
    account: { text: account ?? "", positions: positions.filter((position) => position < offset - 1) },
    folder: {
      text: folder,
      positions: positions.filter((position) => position >= offset).map((position) => position - offset),
    },
  };
};

/** Split highlight positions in a record's tag text (record.js tagTextOf) between its tag names. */
export const displayTags = (names = [], positions = [], separator = ", ") => {
  const starts = names.map((_, i) =>
    names.slice(0, i).reduce((offset, before) => offset + before.length + separator.length, 0),
  );
  return names.map((name, i) => ({
    text: name,
    positions: positions
      .filter((position) => position >= starts[i] && position < starts[i] + name.length)
      .map((position) => position - starts[i]),
  }));
};

// Colors that tell accounts apart, readable in light and dark mode; the most distinct first.
export const ACCOUNT_COLORS = ["#0a84ff", "#f76b15", "#30a46c", "#8e4ec6", "#e5484d", "#12a594", "#d6409f", "#c99400"];

/** Map of account id to color, by the accounts' order in the folder pane. */
export const accountColors = (accounts) =>
  new Map(accounts.map((account, i) => [account.id, ACCOUNT_COLORS[i % ACCOUNT_COLORS.length]]));

/**
 * Where the display name of `Name <address>` ends: the `<` that opens the final
 * `<…>`, if the author ends with one; else -1. String scans, no regex backtracking.
 */
const addressStart = (author) => {
  const end = author.trimEnd().length - 1;
  if (end < 0 || author[end] !== ">") return -1;
  const open = author.indexOf("<", author.lastIndexOf(">", end - 1) + 1);
  return open < end ? open : -1;
};

/**
 * The part of an author to show: the display name, unless a highlight falls
 * outside of it. Positions are shifted to the returned text.
 */
export const displayAuthor = (author, positions = []) => {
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

const DAY = { year: "numeric", month: "numeric", day: "numeric" };
const YEAR = { year: "numeric" };
const TIME = { hour: "2-digit", minute: "2-digit" };
const WEEKDAY = { weekday: "short" };
const DAY_AND_MONTH = { day: "numeric", month: "short" };
const FULL_DATE = { day: "numeric", month: "short", year: "numeric" };

// Creating a DateTimeFormat is expensive and every result row needs several:
// they are kept per options object (the constants above), locale and time zone.
const formatters = new Map();
const formatterFor = (locale, timeZone, options) => {
  let byPlace = formatters.get(options);
  if (!byPlace) formatters.set(options, (byPlace = new Map()));
  const key = `${locale}|${timeZone}`;
  let formatter = byPlace.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { timeZone, ...options });
    byPlace.set(key, formatter);
  }
  return formatter;
};

/** Compact date for a result row: time today, weekday this week, else day and month (and year). */
export const formatDate = (date, now, { locale, timeZone } = {}) => {
  if (!date) return "";
  const format = (options) => formatterFor(locale, timeZone, options).format(date);
  const sameIn = (options) => format(options) === formatterFor(locale, timeZone, options).format(now);

  if (sameIn(DAY)) return format(TIME);
  if (date <= now && now - date < WEEKDAY_DAYS * DAY_MS) return format(WEEKDAY);
  if (sameIn(YEAR)) return format(DAY_AND_MONTH);
  return format(FULL_DATE);
};
