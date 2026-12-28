// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Query language:
//   word            fuzzy match in any field
//   "some phrase"   exact (substring) match
//   from: f:        author        to: t:      recipients (to, cc, bcc)
//   subject: s:     subject       in: folder: account and folder path
//   body: b:        message text only (see body-index.js)
//   tag:            tag names
//   -term           exclude matches
//   inv*2025 *gard  * stands for any text: in header fields anywhere, in the
//                   message text within a word (see body-index.js bodyWords)
//   is:unread is:read is:flagged is:starred
//   has:attachment  only known for messages whose text has been read
//   after: newer:   on or after a date    before: older:  before a date
//                   dates: 2025, 2025-01, 2025-01-15 (local time); ages: 30d 2w 6m 1y

import { normalize } from "./normalize.js";
import { isSubsequence } from "./fuzzy.js";

const FIELD_PREFIXES = {
  from: "author",
  f: "author",
  to: "recipients",
  t: "recipients",
  subject: "subject",
  s: "subject",
  in: "folder",
  folder: "folder",
  body: "body",
  b: "body",
  tag: "tags",
};

const FLAG_VALUES = {
  unread: ["read", false],
  read: ["read", true],
  flagged: ["flagged", true],
  starred: ["flagged", true],
};

const HAS_VALUES = { attachment: "attachment", attachments: "attachment" };

// "after" keeps messages from `at` on, "before" those older than `at`.
const DATE_PREFIXES = { after: "after", newer: "after", before: "before", older: "before" };
const FLIPPED = { after: "before", before: "after" };

const ABSOLUTE_DATE = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/;
const AGE = /^(\d+)([dwmy])$/i;
const MINUTE_MS = 60_000;

/** Start of the given local day, or null if there is no such day. */
const localDate = (year, month, day) => {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
};

/** `now` minus an age like "30d", calendar-aware for months and years. */
const ago = (now, count, unit) => {
  const date = new Date(now);
  if (unit === "d") date.setDate(date.getDate() - count);
  else if (unit === "w") date.setDate(date.getDate() - 7 * count);
  else if (unit === "m") date.setMonth(date.getMonth() - count);
  else date.setFullYear(date.getFullYear() - count);
  return date.getTime();
};

/** The time a date filter's value stands for, or null while it is incomplete or invalid. */
export const parseDateValue = (value, now) => {
  const absolute = value.match(ABSOLUTE_DATE);
  if (absolute) {
    const [, year, month = "1", day = "1"] = absolute;
    return localDate(Number(year), Number(month), Number(day));
  }
  const age = value.match(AGE);
  // Ages count from the start of the minute, so the bound stays put while the user types on.
  if (age) return ago(Math.floor(now / MINUTE_MS) * MINUTE_MS, Number(age[1]), age[2].toLowerCase());
  return null;
};

/** One token of a query: a word, or a (possibly unfinished) quoted phrase with what is glued to it. */
export const QUERY_TOKEN = /[^\s"]*"[^"]*"?|\S+/g;
const PREFIXED = /^([a-z]+):(.*)$/is;

const unquote = (raw) => {
  const quoted = raw.startsWith('"');
  return { quoted, text: quoted ? raw.replace(/^"|"$/g, "") : raw };
};

const parseToken = (token, now) => {
  const negate = token.length > 1 && token.startsWith("-");
  const body = negate ? token.slice(1) : token;
  const [, prefix = "", rest = ""] = body.match(PREFIXED) ?? [];
  const key = prefix.toLowerCase();

  if (key === "is" && FLAG_VALUES[rest.toLowerCase()]) {
    const [flag, value] = FLAG_VALUES[rest.toLowerCase()];
    return { kind: "flag", flag, value: negate ? !value : value };
  }

  if (key === "has" && HAS_VALUES[rest.toLowerCase()]) {
    return { kind: "has", what: HAS_VALUES[rest.toLowerCase()], value: !negate };
  }

  if (DATE_PREFIXES[key]) {
    const at = parseDateValue(rest, now);
    const op = DATE_PREFIXES[key];
    return at === null ? null : { kind: "date", op: negate ? FLIPPED[op] : op, at };
  }

  const field = FIELD_PREFIXES[key];
  const { quoted, text } = unquote(field ? rest : body);
  if (!text) return null;
  const value = normalize(text);
  const term = { kind: "term", field: field ?? "any", value, raw: text, exact: quoted, negate };
  if (!value.includes("*")) return term;
  // Wildcards: the literal pieces between the stars. Nothing but stars matches anything: drop it.
  const segments = value.split("*").filter(Boolean);
  return segments.length ? { ...term, wildcard: true, segments } : null;
};

const addTo = (query, { kind, ...item }) => {
  if (kind === "flag") return { ...query, flags: { ...query.flags, [item.flag]: item.value } };
  if (kind === "date") return { ...query, dates: [...query.dates, item] };
  if (kind === "has") return { ...query, has: { ...query.has, [item.what]: item.value } };
  return { ...query, terms: [...query.terms, item] };
};

/**
 * Parse a raw query string into match terms, flag filters, date filters
 * (`{op: "after" | "before", at}`, `at` in ms; `now` anchors ages like 30d) and
 * `has` filters (`{attachment: true | false}`).
 */
export const parseQuery = (input, now = Date.now()) =>
  (input.match(QUERY_TOKEN) ?? [])
    .map((token) => parseToken(token, now))
    .filter(Boolean)
    .reduce(addTo, { terms: [], flags: {}, dates: [], has: {} });

/** Whether a record's date passes every date filter. */
export const inDateRange = (dates, date) => dates.every(({ op, at }) => (op === "after" ? date >= at : date < at));

/** Free words shorter than this are not looked up in the message text: they would match nearly everything. */
export const MIN_FREE_BODY_TERM = 3;

/** The characters of a term that have to match: its value without wildcards. */
export const literalLength = (term) => (term.wildcard ? term.segments.join("").length : term.value.length);

/** Whether a term is looked up in the message text (given a body index): body: terms and long enough free words. */
export const searchesText = (term) =>
  term.field === "body" || (term.field === "any" && literalLength(term) >= MIN_FREE_BODY_TERM);

/**
 * Every record matching `term` also matches `previous`. Wildcard terms only imply themselves.
 * In the headers a term matches as a subsequence (or substring, if exact); in the
 * text its words match as word prefixes. So a term looked up in the text implies
 * `previous` only if `previous` was looked up there too and is a prefix of it:
 * `in` (headers only) does not cover `inv`, nor does `ac` cover `abc`.
 */
const implies = (term, previous, withText) => {
  if (term.wildcard || previous.wildcard) return sameTerm(term, previous);
  if (term.field !== previous.field) return false;
  if (withText && searchesText(term))
    return searchesText(previous) && term.value.startsWith(previous.value) && (term.exact || !previous.exact);
  return previous.exact ? term.exact && term.value.includes(previous.value) : isSubsequence(previous.value, term.value);
};

const sameTerm = (a, b) => a.field === b.field && a.value === b.value && a.exact === b.exact;

/**
 * Whether `next` matches a subset of what `previous` matched, so searching
 * only the previous matches gives the full answer (incremental narrowing).
 * `withText`: both were searched with a body index, so terms matched the message text too.
 */
export const refines = (next, previous, { withText = false } = {}) => {
  const positive = next.terms.filter((t) => !t.negate);
  const negative = next.terms.filter((t) => t.negate);
  return (
    Object.entries(previous.flags).every(([flag, value]) => next.flags[flag] === value) &&
    Object.entries(previous.has).every(([what, value]) => next.has[what] === value) &&
    previous.dates.every((old) =>
      next.dates.some((d) => d.op === old.op && (old.op === "after" ? d.at >= old.at : d.at <= old.at)),
    ) &&
    previous.terms.every((old) =>
      old.negate ? negative.some((t) => sameTerm(t, old)) : positive.some((t) => implies(t, old, withText)),
    )
  );
};
