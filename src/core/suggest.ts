// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autocompletion for the search box. The word at the cursor decides what is
// suggested:
//   fr            keys starting with it (from:), then values it matches as a plain word
//   from:an       values of that key: senders, ranked by match, how often and how recently
//   (empty box)   a few starting points (is:unread, newer:7d, from: …)
// A suggestion replaces the word at the cursor: `{start, end}` of the input.
// Values come from a vocabulary built from the index (buildVocabulary).

import { normalize } from "./normalize.ts";
import { fuzzyScore, exactScore, isSubsequence, NO_MATCH } from "./fuzzy.ts";
import { lookup } from "./lookup.ts";
import { placeOf, type MessageRecord } from "./record.ts";
import { createTopK } from "./top-k.ts";
import { QUERY_TOKEN } from "./query.ts";
import { recency } from "./time.ts";

/** The kinds of values the vocabulary holds. */
export type VocabularyKind = "author" | "recipients" | "folder" | "tags";
/** What a key's values are: from the vocabulary, a fixed list, dates, or nothing to suggest. */
type ValueKind = VocabularyKind | "is" | "has" | "age" | "date";

/** The keys offered, in the order offered, with what their values are. */
export const KEYS: readonly { readonly key: string; readonly detail: string; readonly values?: ValueKind }[] = [
  { key: "from", detail: "sender", values: "author" },
  { key: "in", detail: "account or folder", values: "folder" },
  { key: "to", detail: "recipient", values: "recipients" },
  { key: "tag", detail: "tag", values: "tags" },
  { key: "is", detail: "unread, read, flagged", values: "is" },
  { key: "has", detail: "attachment", values: "has" },
  { key: "newer", detail: "age: 7d, 6m", values: "age" },
  { key: "older", detail: "age: 30d, 1y", values: "age" },
  { key: "after", detail: "date: 2025-01", values: "date" },
  { key: "before", detail: "date: 2025-01", values: "date" },
  { key: "subject", detail: "subject" },
  { key: "body", detail: "message text" },
];

/** Every prefix the query language knows (query.ts), mapped to the kind of its values (null: none). */
const VALUES_OF: Readonly<Record<string, ValueKind | null>> = {
  ...Object.fromEntries(KEYS.map(({ key, values }) => [key, values ?? null])),
  f: "author",
  t: "recipients",
  folder: "folder",
  s: null,
  b: null,
};

interface StaticValue {
  readonly value: string;
  readonly detail: string;
}

const STATIC_VALUES: Readonly<Partial<Record<ValueKind, readonly StaticValue[]>>> = {
  is: [
    { value: "unread", detail: "not read yet" },
    { value: "read", detail: "already read" },
    { value: "flagged", detail: "starred" },
  ],
  has: [{ value: "attachment", detail: "a file attached" }],
  age: [
    { value: "1d", detail: "a day" },
    { value: "7d", detail: "a week" },
    { value: "30d", detail: "a month" },
    { value: "6m", detail: "half a year" },
    { value: "1y", detail: "a year" },
  ],
};

/** A suggestion: accepting it replaces the word at the cursor with `insert`. */
export interface Suggestion {
  readonly insert: string;
  readonly label: string;
  readonly detail: string;
  /** A key (`from:`) or a value (`from:anna`). */
  readonly kind: "key" | "value";
}

const STARTERS: readonly Omit<Suggestion, "kind">[] = [
  { insert: "from:", label: "from:", detail: "sender" },
  { insert: "in:", label: "in:", detail: "account or folder" },
  { insert: "is:unread ", label: "is:unread", detail: "not read yet" },
  { insert: "newer:7d ", label: "newer:7d", detail: "this week" },
  { insert: "has:attachment ", label: "has:attachment", detail: "a file attached" },
  { insert: "tag:", label: "tag:", detail: "tag" },
];

export const SUGGESTION_LIMIT = 6;
/** Plain words shorter than this get no value suggestions: they would match nearly everything. */
const MIN_FREE_WORD = 2;
/** Values suggested per kind for a plain word, so one kind does not crowd out the others. */
const FREE_PER_KIND = 2;
const RECENCY_HALF_LIFE_DAYS = 90;

// --- the word at the cursor ------------------------------------------------

export interface TokenAt {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The token the cursor is in or right after; empty text between tokens. */
export const tokenAt = (input: string, cursor: number): TokenAt => {
  const found = [...input.matchAll(QUERY_TOKEN)]
    .map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] }))
    .find(({ start, end }) => start <= cursor && cursor <= end);
  return found ?? { start: cursor, end: cursor, text: "" };
};

// --- vocabulary --------------------------------------------------------------

/** Header strings longer than this are cut before parsing: no real mailbox list needs more. */
const MAX_ADDRESS_TEXT = 4000;
const BARE_ADDRESS = /^[^<>"]+@[^<>"]+$/;

/** Split a header string at the commas outside of quotes. */
const splitMailboxes = (text: string): readonly string[] => {
  // Quotes and commas are ASCII: UTF-16 code units are enough to find them.
  const { pieces, start } = Array.from({ length: text.length }, (_, i) => i).reduce<{
    readonly pieces: readonly string[];
    readonly start: number;
    readonly quoted: boolean;
  }>(
    (state, i) => {
      const char = text.charAt(i);
      if (char === '"') return { ...state, quoted: !state.quoted };
      if (char === "," && !state.quoted)
        return { ...state, pieces: [...state.pieces, text.slice(state.start, i)], start: i + 1 };
      return state;
    },
    { pieces: [], start: 0, quoted: false },
  );
  return [...pieces, text.slice(start)];
};

const unquoteName = (name: string): string =>
  name.length > 1 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name;

export interface Mailbox {
  readonly name: string;
  readonly address: string;
}

/** One mailbox like `"Ann" <a@x>` or `a@x`, or null. Plain string scans: no backtracking. */
const mailboxOf = (piece: string): Mailbox | null => {
  const open = piece.indexOf("<");
  const close = open < 0 ? -1 : piece.indexOf(">", open);
  if (close > open) {
    return { name: unquoteName(piece.slice(0, open).trim()).trim(), address: piece.slice(open + 1, close).trim() };
  }
  const bare = piece.split(/\s+/).find((word) => BARE_ADDRESS.test(word));
  return bare ? { name: "", address: bare } : null;
};

/** Each mailbox in a header string like `Ann <a@x>, b@y`. */
export const parseAddresses = (raw: string | null | undefined): readonly Mailbox[] => {
  const text = (raw ?? "").slice(0, MAX_ADDRESS_TEXT);
  const found = splitMailboxes(text)
    .map(mailboxOf)
    .filter((box) => box !== null && Boolean(box.name || box.address)) as readonly Mailbox[];
  if (found.length === 0 && text.trim()) return [{ name: text.trim(), address: "" }];
  return found;
};

/** A value that can be suggested: what is inserted, what is shown, and its normalized label to match. */
export interface VocabularyValue {
  readonly value: string;
  readonly label: string;
  readonly text: string;
  /** Adds up the messages with this value, recent ones counting more. */
  readonly weight: number;
}

export type Vocabulary = Readonly<Record<VocabularyKind, readonly VocabularyValue[]>>;

const mailbox = ({ name, address }: Mailbox): { readonly value: string; readonly label: string } => ({
  value: address || name,
  label: name && address ? `${name} <${address}>` : address || name,
});

/** Every message counts at least this much, however old: weights only order the values. */
const MIN_MESSAGE_WEIGHT = 0.01;

interface Weighted {
  readonly raw: string;
  readonly weight: number;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The total weight per distinct raw string. */
const tally = (items: readonly Weighted[]): readonly Weighted[] =>
  [...Map.groupBy(items, ({ raw }) => raw)].map(([raw, group]) => ({
    raw,
    weight: sum(group.map(({ weight }) => weight)),
  }));

/**
 * The weight per raw header string and kind. Adding these up before parsing
 * pays off: the strings repeat a lot, and parsing them is the costly part.
 */
const tallyHeaders = (
  entries: readonly { readonly record: MessageRecord }[],
  now: number,
): Readonly<Record<VocabularyKind, readonly Weighted[]>> => {
  const weighted = entries.map(({ record }) => ({
    record,
    weight: recency(record.date, now, RECENCY_HALF_LIFE_DAYS) + MIN_MESSAGE_WEIGHT,
  }));
  return {
    author: tally(weighted.map(({ record, weight }) => ({ raw: record.author, weight }))),
    recipients: tally(weighted.map(({ record, weight }) => ({ raw: record.recipients, weight }))),
    folder: tally(weighted.map(({ record, weight }) => ({ raw: placeOf(record), weight }))),
    tags: tally(weighted.flatMap(({ record, weight }) => (record.tagNames ?? []).map((raw) => ({ raw, weight })))),
  };
};

/** The values of one kind, merged case-insensitively (the first spelling wins), most used first. */
const mergeValues = (
  values: readonly { readonly value: string; readonly label: string; readonly weight: number }[],
): readonly VocabularyValue[] =>
  [
    ...Map.groupBy(
      values.filter(({ value }) => value),
      ({ value }) => value.toLowerCase(),
    ).values(),
  ]
    .map((group) => {
      const [{ value, label } = { value: "", label: "" }] = group;
      return { value, label, text: normalize(label), weight: sum(group.map(({ weight }) => weight)) };
    })
    .sort((a, b) => b.weight - a.weight);

/** The mailboxes in each tallied header string, with that string's weight. */
const mailboxValues = (
  tallied: readonly Weighted[],
): readonly { readonly value: string; readonly label: string; readonly weight: number }[] =>
  tallied.flatMap(({ raw, weight }) => parseAddresses(raw).map((box) => ({ ...mailbox(box), weight })));

/**
 * The values of the index's messages that can be suggested, per kind, most
 * used first. A value's weight adds up its messages, recent ones counting more.
 */
export const buildVocabulary = (
  entries: readonly { readonly record: MessageRecord }[],
  now: number = Date.now(),
): Vocabulary => {
  const raw = tallyHeaders(entries, now);
  const plain = (tallied: readonly Weighted[]): readonly VocabularyValue[] =>
    mergeValues(tallied.map(({ raw: value, weight }) => ({ value, label: value, weight })));
  return {
    author: mergeValues(mailboxValues(raw.author)),
    recipients: mergeValues(mailboxValues(raw.recipients)),
    folder: plain(raw.folder),
    tags: plain(raw.tags),
  };
};

// --- suggestions ------------------------------------------------------------

const quoted = (value: string): string => (/[\s"]/.test(value) ? `"${value.replaceAll('"', "")}"` : value);

const unquote = (value: string): string => value.replace(/^"/, "").replace(/"$/, "");

/** How much use counts in a value's rank, per doubling of its weight, next to the match quality. */
const RANK_PER_USE_DOUBLING = 8;

interface RankedValue {
  readonly item: VocabularyValue;
  readonly rank: number;
}

/** The best `limit` vocabulary values for `prefix`: match quality, then use. */
const rankValues = (
  list: readonly VocabularyValue[],
  prefix: string,
  limit: number,
  score: (pattern: string, text: string) => number = fuzzyScore,
): readonly VocabularyValue[] => {
  if (!prefix) return list.slice(0, limit);
  const top = createTopK<RankedValue>(limit, (a, b) => b.rank - a.rank);
  list
    .filter((item) => isSubsequence(prefix, item.text))
    .map((item) => ({ item, quality: score(prefix, item.text) }))
    .filter(({ quality }) => quality !== NO_MATCH)
    .forEach(({ item, quality }) => {
      top.offer({ item, rank: quality + RANK_PER_USE_DOUBLING * Math.log2(1 + item.weight) });
    });
  return top.items().map(({ item }) => item);
};

const pad = (number: number): string => String(number).padStart(2, "0");
const DECEMBER = 11;

/** A typed year offers that year and its months up to now, newest first. */
const typedYearValues = (prefix: string, year: number, month: number): readonly StaticValue[] => {
  const typedYear = /^(\d{4})/.exec(prefix)?.[1];
  if (!typedYear || Number(typedYear) > year) return [];
  const lastMonth = Number(typedYear) === year ? month : DECEMBER;
  const months = Array.from({ length: lastMonth + 1 }, (_, i) => lastMonth - i);
  return [
    { value: typedYear, detail: "" },
    ...months.map((monthIndex) => ({ value: `${typedYear}-${pad(monthIndex + 1)}`, detail: "" })),
  ];
};

/** Dates for after: and before:, the most likely first: this month, last month, this year … */
const dateValues = (prefix: string, now: number): readonly StaticValue[] => {
  const today = new Date(now);
  const year = today.getFullYear();
  const month = today.getMonth();
  const lastMonth = new Date(year, month - 1, 1);
  const candidates = [
    { value: `${year}-${pad(month + 1)}`, detail: "this month" },
    { value: `${lastMonth.getFullYear()}-${pad(lastMonth.getMonth() + 1)}`, detail: "last month" },
    { value: `${year}`, detail: "this year" },
    { value: `${year - 1}`, detail: "last year" },
    { value: `${year}-${pad(month + 1)}-${pad(today.getDate())}`, detail: "today" },
    ...typedYearValues(prefix, year, month),
  ].filter(({ value }) => value.startsWith(prefix));
  // The first of each value: the likeliest reading of it.
  return [...Map.groupBy(candidates, ({ value }) => value).values()].flatMap(([first]) => (first ? [first] : []));
};

interface SuggestContext {
  readonly vocabulary: Vocabulary | null;
  readonly now: number;
  readonly limit: number;
}

/** A typed `key:value`: the kind of the key's values, the key as typed, "-" or "" before it, and the value typed so far. */
interface TypedValue {
  readonly kind: ValueKind;
  readonly typedKey: string;
  readonly negate: string;
  readonly prefix: string;
}

/** Values for a typed `key:` matching what is typed after it, as suggestions. */
const valueSuggestions = (
  { kind, typedKey, negate, prefix }: TypedValue,
  { vocabulary, now, limit }: SuggestContext,
): readonly Suggestion[] => {
  const make = (value: string, label: string, detail: string): Suggestion => ({
    insert: `${negate}${typedKey}:${quoted(value)} `,
    label: `${typedKey}:${label}`,
    detail,
    kind: "value",
  });
  const typed = normalize(prefix);
  if (kind === "date") return dateValues(prefix, now).map(({ value, detail }) => make(value, value, detail));
  const fixed = STATIC_VALUES[kind];
  if (fixed) {
    return fixed.filter(({ value }) => value.startsWith(typed)).map(({ value, detail }) => make(value, value, detail));
  }
  if (kind === "is" || kind === "has" || kind === "age") return [];
  return rankValues(vocabulary?.[kind] ?? [], typed, limit).map(({ value, label }) => make(value, label, ""));
};

/** The kinds of values a plain word is suggested as, with the key each goes with. */
const FREE_WORD_KINDS: readonly (readonly [VocabularyKind, string])[] = [
  ["author", "from"],
  ["folder", "in"],
  ["tags", "tag"],
];

/** For a plain word: senders, places and tags containing it, as filters. */
const freeWordSuggestions = (word: string, vocabulary: Vocabulary | null, limit: number): readonly Suggestion[] => {
  const typed = normalize(word);
  if (typed.length < MIN_FREE_WORD || !vocabulary) return [];
  return FREE_WORD_KINDS.flatMap(([kind, key]) =>
    rankValues(vocabulary[kind], typed, FREE_PER_KIND, exactScore).map(({ value, label }): Suggestion => ({
      insert: `${key}:${quoted(value)} `,
      label: `${key}:${label}`,
      detail: "",
      kind: "value",
    })),
  ).slice(0, limit);
};

export interface Suggestions {
  readonly start: number;
  readonly end: number;
  readonly items: readonly Suggestion[];
}

/**
 * Suggestions for the word at `cursor` in `input`. Accepting an item replaces
 * `input.slice(start, end)` with its `insert`.
 */
export const suggest = ({
  input,
  cursor = input.length,
  vocabulary = null,
  now = Date.now(),
  limit = SUGGESTION_LIMIT,
}: {
  readonly input: string;
  readonly cursor?: number | undefined;
  readonly vocabulary?: Vocabulary | null;
  readonly now?: number;
  readonly limit?: number;
}): Suggestions => {
  const { start, end, text } = tokenAt(input, cursor);
  // Nothing to offer that is already there.
  const items = suggestionsFor(text, input, { vocabulary, now, limit })
    .filter((item) => item.insert.trim() !== text)
    .slice(0, limit);
  return { start, end, items };
};

const PREFIXED = /^([a-z]+):(.*)$/is;

const starterSuggestion = (starter: Omit<Suggestion, "kind">): Suggestion => ({
  ...starter,
  kind: starter.insert.endsWith(" ") ? "value" : "key",
});

/** For `key:value`: values of that key; nothing for keys without values or what is no key. */
const prefixedSuggestions = (
  typedKey: string,
  prefix: string,
  negate: string,
  context: SuggestContext,
): readonly Suggestion[] => {
  const kind = lookup(VALUES_OF, typedKey.toLowerCase());
  return kind ? valueSuggestions({ kind, typedKey, negate, prefix: unquote(prefix) }, context) : [];
};

/** The keys starting with `typed`, as suggestions. */
const keySuggestions = (typed: string, negate: string): readonly Suggestion[] => {
  const lower = typed.toLowerCase();
  return KEYS.filter(({ key }) => key.startsWith(lower)).map(({ key, detail }) => ({
    insert: `${negate}${key}:`,
    label: `${key}:`,
    detail,
    kind: "key",
  }));
};

/** The suggestions for the word `text` of `input`, before dropping what is typed already. */
const suggestionsFor = (text: string, input: string, context: SuggestContext): readonly Suggestion[] => {
  if (!text) return input.trim() ? [] : STARTERS.map(starterSuggestion);
  const negate = text.length > 1 && text.startsWith("-") ? "-" : "";
  const body = text.slice(negate.length);
  const prefixed = PREFIXED.exec(body);
  if (prefixed) return prefixedSuggestions(prefixed[1] ?? "", prefixed[2] ?? "", negate, context);
  if (body.includes('"')) return [];
  const free = negate ? [] : freeWordSuggestions(body, context.vocabulary, context.limit);
  return [...keySuggestions(body, negate), ...free];
};
