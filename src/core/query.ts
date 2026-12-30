// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Query language:
//   word            fuzzy match in any field
//   "some phrase"   exact (substring) match
//   from: f:        author        to: t:      recipients (to, cc, bcc)
//   subject: s:     subject       in: folder: account and folder path
//   body: b:        message text only (see body-index.ts)
//   tag:            tag names
//   -term           exclude matches
//   inv*2025 *gard  * stands for any text: in header fields anywhere, in the
//                   message text within a word (see body-index.ts bodyWords)
//   is:unread is:read is:flagged is:starred
//   has:attachment  only known for messages whose text has been read
//   after: newer:   on or after a date    before: older:  before a date
//                   dates: 2025, 2025-01, 2025-01-15 (local time); ages: 30d 2w 6m 1y

import { fold } from "./normalize.ts";
import { isSubsequence } from "./fuzzy.ts";
import { lookup } from "./lookup.ts";

/** The header fields a term can be limited to. */
export type HeaderField = "author" | "recipients" | "subject" | "folder" | "tags";
/** Where a term matches: one header field, the message text only, or anywhere. */
export type Field = HeaderField | "body" | "any";

interface TermBase {
  readonly field: Field;
  /** Folded for matching (see fold() in normalize.ts). */
  readonly value: string;
  /** As typed, without quotes. */
  readonly raw: string;
  /** Quoted: a substring match instead of a fuzzy one. */
  readonly exact: boolean;
  readonly negate: boolean;
}

export interface PlainTerm extends TermBase {
  readonly wildcard?: false;
}

/** A term with `*`: the literal pieces between the stars, in order. */
export interface WildcardTerm extends TermBase {
  readonly wildcard: true;
  readonly segments: readonly string[];
}

export type Term = PlainTerm | WildcardTerm;

export type Flag = "read" | "flagged";

/** "after" keeps messages from `at` (ms) on, "before" those older than `at`. */
export interface DateFilter {
  readonly op: "after" | "before";
  readonly at: number;
}

export interface Query {
  readonly terms: readonly Term[];
  readonly flags: Readonly<Partial<Record<Flag, boolean>>>;
  readonly dates: readonly DateFilter[];
  readonly has: { readonly attachment?: boolean };
}

const FIELD_PREFIXES: Readonly<Record<string, Field>> = {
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

const FLAG_VALUES: Readonly<Record<string, readonly [Flag, boolean]>> = {
  unread: ["read", false],
  read: ["read", true],
  flagged: ["flagged", true],
  starred: ["flagged", true],
};

const HAS_VALUES: Readonly<Record<string, "attachment">> = { attachment: "attachment", attachments: "attachment" };

const DATE_PREFIXES: Readonly<Record<string, DateFilter["op"]>> = {
  after: "after",
  newer: "after",
  before: "before",
  older: "before",
};
const FLIPPED = { after: "before", before: "after" } as const;

const ABSOLUTE_DATE = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/;
const AGE = /^(\d+)([dwmy])$/i;
const MINUTE_MS = 60_000;
const DAYS_PER_WEEK = 7;

/** Start of the given local day, or null if there is no such day. */
const localDate = (year: number, month: number, day: number): number | null => {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
};

/** How far back an age unit moves a date's [year, month, day]. */
const AGE_UNITS: Readonly<Record<string, (count: number) => readonly [number, number, number]>> = {
  d: (count) => [0, 0, count],
  w: (count) => [0, 0, DAYS_PER_WEEK * count],
  m: (count) => [0, count, 0],
  y: (count) => [count, 0, 0],
};

/** `now` minus an age like "30d", calendar-aware for months and years. */
const ago = (now: number, count: number, unit: string): number => {
  const [years, months, days] = lookup(AGE_UNITS, unit)?.(count) ?? [0, 0, 0];
  const date = new Date(now);
  return new Date(
    date.getFullYear() - years,
    date.getMonth() - months,
    date.getDate() - days,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  ).getTime();
};

/** The time a date filter's value stands for, or null while it is incomplete or invalid. */
export const parseDateValue = (value: string, now: number): number | null => {
  const absolute = ABSOLUTE_DATE.exec(value);
  if (absolute) {
    const [, year = "", month = "1", day = "1"] = absolute;
    return localDate(Number(year), Number(month), Number(day));
  }
  const age = AGE.exec(value);
  if (!age) return null;
  const [, count = "", unit = ""] = age;
  // Ages count from the start of the minute, so the bound stays put while the user types on.
  return ago(Math.floor(now / MINUTE_MS) * MINUTE_MS, Number(count), unit.toLowerCase());
};

/** One token of a query: a word, or a (possibly unfinished) quoted phrase with what is glued to it. */
export const QUERY_TOKEN = /[^\s"]*"[^"]*"?|\S+/g;
const PREFIXED = /^([a-z]+):(.*)$/is;

const unquote = (raw: string): { readonly quoted: boolean; readonly text: string } => {
  const quoted = raw.startsWith('"');
  return { quoted, text: quoted ? raw.replace(/^"|"$/g, "") : raw };
};

/** What one token of a query is. */
type Token =
  | { readonly kind: "flag"; readonly flag: Flag; readonly value: boolean }
  | { readonly kind: "has"; readonly what: "attachment"; readonly value: boolean }
  | { readonly kind: "date"; readonly filter: DateFilter }
  | { readonly kind: "term"; readonly term: Term };

/** `is:unread` and the like: a filter on a message flag, or undefined if `rest` names none. */
const parseFlag = (rest: string, negate: boolean): Token | undefined => {
  const known = lookup(FLAG_VALUES, rest.toLowerCase());
  if (!known) return undefined;
  const [flag, value] = known;
  return { kind: "flag", flag, value: negate ? !value : value };
};

/** `has:attachment`, or undefined if `rest` names nothing a message can have. */
const parseHas = (rest: string, negate: boolean): Token | undefined => {
  const what = lookup(HAS_VALUES, rest.toLowerCase());
  return what ? { kind: "has", what, value: !negate } : undefined;
};

/** `after:2025-01`, `older:6m` and the like: a date filter, or null while its value is incomplete. */
const parseDate = (op: DateFilter["op"], rest: string, negate: boolean, now: number): Token | null => {
  const at = parseDateValue(rest, now);
  return at === null ? null : { kind: "date", filter: { op: negate ? FLIPPED[op] : op, at } };
};

/** A word or phrase to match, in `field` or any field; null if there is nothing to match. */
const parseTerm = (field: Field | undefined, raw: string, negate: boolean): Token | null => {
  const { quoted, text } = unquote(raw);
  if (!text) return null;
  const value = fold(text);
  const term: PlainTerm = { field: field ?? "any", value, raw: text, exact: quoted, negate };
  if (!value.includes("*")) return { kind: "term", term };
  // Wildcards: the literal pieces between the stars. Nothing but stars matches anything: drop it.
  const segments = value.split("*").filter(Boolean);
  return segments.length ? { kind: "term", term: { ...term, wildcard: true, segments } } : null;
};

/** What the `key:` before a value parses it as, if it is not a field. */
const FILTER_PARSERS: Readonly<Record<string, (rest: string, negate: boolean) => Token | undefined>> = {
  is: parseFlag,
  has: parseHas,
};

const parseToken = (token: string, now: number): Token | null => {
  const negate = token.length > 1 && token.startsWith("-");
  const body = negate ? token.slice(1) : token;
  const [, prefix = "", rest = ""] = PREFIXED.exec(body) ?? [];
  const key = prefix.toLowerCase();

  const filter = lookup(FILTER_PARSERS, key)?.(rest, negate);
  if (filter) return filter;
  const dateOp = lookup(DATE_PREFIXES, key);
  if (dateOp) return parseDate(dateOp, rest, negate, now);
  const field = lookup(FIELD_PREFIXES, key);
  return parseTerm(field, field ? rest : body, negate);
};

const addTo = (query: Query, token: Token): Query => {
  switch (token.kind) {
    case "flag":
      return { ...query, flags: { ...query.flags, [token.flag]: token.value } };
    case "date":
      return { ...query, dates: [...query.dates, token.filter] };
    case "has":
      return { ...query, has: { ...query.has, [token.what]: token.value } };
    case "term":
      return { ...query, terms: [...query.terms, token.term] };
  }
};

const EMPTY_QUERY: Query = { terms: [], flags: {}, dates: [], has: {} };

/**
 * Parse a raw query string into match terms, flag filters, date filters
 * (`now` anchors ages like 30d) and `has` filters.
 */
export const parseQuery = (input: string, now: number = Date.now()): Query =>
  (input.match(QUERY_TOKEN) ?? [])
    .map((token) => parseToken(token, now))
    .filter((token) => token !== null)
    .reduce(addTo, EMPTY_QUERY);

/** Whether a record's date passes every date filter. */
export const inDateRange = (dates: readonly DateFilter[], date: number): boolean =>
  dates.every(({ op, at }) => (op === "after" ? date >= at : date < at));

/** Free words shorter than this are not looked up in the message text: they would match nearly everything. */
export const MIN_FREE_BODY_TERM = 3;

/** The characters of a term that have to match: its value without wildcards. */
export const literalLength = (term: Term): number =>
  term.wildcard ? term.segments.join("").length : term.value.length;

/** Whether a term is looked up in the message text (given a body index): body: terms and long enough free words. */
export const searchesText = (term: Term): boolean =>
  term.field === "body" || (term.field === "any" && literalLength(term) >= MIN_FREE_BODY_TERM);

const sameTerm = (a: Term, b: Term): boolean => a.field === b.field && a.value === b.value && a.exact === b.exact;

/** `implies` for a term looked up in the message text, where words match as word prefixes. */
const impliesInText = (term: Term, previous: Term): boolean =>
  searchesText(previous) && term.value.startsWith(previous.value) && (term.exact || !previous.exact);

/**
 * Every record matching `term` also matches `previous`. Wildcard terms only imply themselves.
 * In the headers a term matches as a subsequence (or substring, if exact); in the
 * text its words match as word prefixes. So a term looked up in the text implies
 * `previous` only if `previous` was looked up there too and is a prefix of it:
 * `in` (headers only) does not cover `inv`, nor does `ac` cover `abc`.
 */
const implies = (term: Term, previous: Term, withText: boolean): boolean => {
  if (term.wildcard || previous.wildcard) return sameTerm(term, previous);
  if (term.field !== previous.field) return false;
  if (withText && searchesText(term)) return impliesInText(term, previous);
  return previous.exact ? term.exact && term.value.includes(previous.value) : isSubsequence(previous.value, term.value);
};

/** Whether date filter `date` keeps no message that `old` drops. */
const narrowsDate = (date: DateFilter, old: DateFilter): boolean =>
  date.op === old.op && (old.op === "after" ? date.at >= old.at : date.at <= old.at);

/**
 * Whether `next` matches a subset of what `previous` matched, so searching
 * only the previous matches gives the full answer (incremental narrowing).
 * `withText`: both were searched with a body index, so terms matched the message text too.
 */
export const refines = (
  next: Query,
  previous: Query,
  { withText = false }: { readonly withText?: boolean } = {},
): boolean => {
  const positive = next.terms.filter((term) => !term.negate);
  const negative = next.terms.filter((term) => term.negate);
  return (
    Object.entries(previous.flags).every(([flag, value]) => next.flags[flag as Flag] === value) &&
    Object.entries(previous.has).every(([what, value]) => next.has[what as "attachment"] === value) &&
    previous.dates.every((old) => next.dates.some((date) => narrowsDate(date, old))) &&
    previous.terms.every((old) =>
      old.negate ? negative.some((term) => sameTerm(term, old)) : positive.some((term) => implies(term, old, withText)),
    )
  );
};
