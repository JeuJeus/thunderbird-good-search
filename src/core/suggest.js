// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autocompletion for the search box. The word at the cursor decides what is
// suggested:
//   fr            keys starting with it (from:), then values it matches as a plain word
//   from:an       values of that key: senders, ranked by match, how often and how recently
//   (empty box)   a few starting points (is:unread, newer:7d, from: …)
// A suggestion replaces the word at the cursor: `{start, end}` of the input.
// Values come from a vocabulary built from the index (buildVocabulary).

import { normalize } from "./normalize.js";
import { fuzzyScore, exactScore, isSubsequence, NO_MATCH } from "./fuzzy.js";
import { placeOf } from "./record.js";
import { createTopK } from "./top-k.js";

/** The keys offered, in the order offered, with what their values are. */
export const KEYS = [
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

/** Every prefix the query language knows (query.js), mapped to the kind of its values. */
const VALUES_OF = {
  ...Object.fromEntries(KEYS.map(({ key, values }) => [key, values])),
  f: "author",
  t: "recipients",
  folder: "folder",
  s: undefined,
  b: undefined,
};

const STATIC_VALUES = {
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

const STARTERS = [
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
const DAY_MS = 86_400_000;

// --- the word at the cursor ------------------------------------------------

const TOKEN = /[^\s"]*"[^"]*"?|\S+/g;

/** The token the cursor is in or right after, as `{start, end, text}`; empty text between tokens. */
export const tokenAt = (input, cursor) => {
  for (const match of input.matchAll(TOKEN)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start <= cursor && cursor <= end) return { start, end, text: match[0] };
  }
  return { start: cursor, end: cursor, text: "" };
};

// --- vocabulary --------------------------------------------------------------

/** Header strings longer than this are cut before parsing: no real mailbox list needs more. */
const MAX_ADDRESS_TEXT = 4000;
const BARE_ADDRESS = /^[^<>"]+@[^<>"]+$/;

/** Split a header string at the commas outside of quotes. */
const splitMailboxes = (text) => {
  const pieces = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === "," && !quoted) {
      pieces.push(text.slice(start, i));
      start = i + 1;
    }
  }
  pieces.push(text.slice(start));
  return pieces;
};

const unquoteName = (name) =>
  name.length > 1 && name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name;

/** `{name, address}` of one mailbox like `"Ann" <a@x>` or `a@x`, or null. Plain string scans: no backtracking. */
const mailboxOf = (piece) => {
  const open = piece.indexOf("<");
  const close = open < 0 ? -1 : piece.indexOf(">", open);
  if (close > open) {
    return { name: unquoteName(piece.slice(0, open).trim()).trim(), address: piece.slice(open + 1, close).trim() };
  }
  const bare = piece.split(/\s+/).find((word) => BARE_ADDRESS.test(word));
  return bare ? { name: "", address: bare } : null;
};

/** The `{name, address}` of each mailbox in a header string like `Ann <a@x>, b@y`. */
export const parseAddresses = (raw) => {
  const text = (raw ?? "").slice(0, MAX_ADDRESS_TEXT);
  const found = splitMailboxes(text)
    .map(mailboxOf)
    .filter((box) => box && (box.name || box.address));
  if (found.length === 0 && text.trim()) found.push({ name: text.trim(), address: "" });
  return found;
};

const mailbox = ({ name, address }) => ({
  value: address || name,
  label: name && address ? `${name} <${address}>` : address || name,
});

/**
 * The values of the index's messages that can be suggested, per kind, most
 * used first: `{author, recipients, folder, tags}`, each `[{value, label, text, weight}]`.
 * `weight` adds up the messages, recent ones counting more.
 */
export const buildVocabulary = (entries, now = Date.now()) => {
  // Add up the weight per raw header string first: they repeat a lot, and parsing is the costly part.
  const raw = { author: new Map(), recipients: new Map(), folder: new Map(), tags: new Map() };
  const tally = (map, key, weight) => map.set(key, (map.get(key) ?? 0) + weight);
  for (const { record } of entries) {
    const ageDays = Math.max(0, (now - record.date) / DAY_MS);
    const weight = 2 ** (-ageDays / RECENCY_HALF_LIFE_DAYS) + 0.01;
    tally(raw.author, record.author ?? "", weight);
    tally(raw.recipients, record.recipients ?? "", weight);
    tally(raw.folder, placeOf(record), weight);
    for (const tag of record.tagNames ?? []) tally(raw.tags, tag, weight);
  }

  const kinds = { author: new Map(), recipients: new Map(), folder: new Map(), tags: new Map() };
  const add = (kind, { value, label }, weight) => {
    if (!value) return;
    const id = value.toLowerCase();
    const known = kinds[kind].get(id);
    if (known) known.weight += weight;
    else kinds[kind].set(id, { value, label, text: normalize(label), weight });
  };
  for (const kind of ["author", "recipients"]) {
    for (const [text, weight] of raw[kind]) for (const box of parseAddresses(text)) add(kind, mailbox(box), weight);
  }
  for (const kind of ["folder", "tags"]) {
    for (const [value, weight] of raw[kind]) add(kind, { value, label: value }, weight);
  }
  return Object.fromEntries(
    Object.entries(kinds).map(([kind, map]) => [kind, [...map.values()].sort((a, b) => b.weight - a.weight)]),
  );
};

// --- suggestions ------------------------------------------------------------

const quoted = (value) => (/[\s"]/.test(value) ? `"${value.replaceAll('"', "")}"` : value);

const unquote = (value) => value.replace(/^"/, "").replace(/"$/, "");

/** The best `limit` vocabulary values for `prefix`: match quality, then use. */
const rankValues = (list, prefix, limit, score = fuzzyScore) => {
  if (!prefix) return list.slice(0, limit);
  const top = createTopK(limit, (a, b) => b.rank - a.rank);
  for (const item of list) {
    if (!isSubsequence(prefix, item.text)) continue;
    const s = score(prefix, item.text);
    if (s !== NO_MATCH) top.offer({ item, rank: s + 8 * Math.log2(1 + item.weight) });
  }
  return top.items().map(({ item }) => item);
};

const pad = (n) => String(n).padStart(2, "0");

/** Dates for after: and before:, the most likely first: this month, last month, this year … */
const dateValues = (prefix, now) => {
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
  ];
  // A typed year offers that year and its months, newest first.
  const typedYear = prefix.match(/^(\d{4})/)?.[1];
  if (typedYear && Number(typedYear) <= year) {
    const lastOfYear = Number(typedYear) === year ? month : 11;
    candidates.push({ value: typedYear, detail: "" });
    for (let m = lastOfYear; m >= 0; m--) candidates.push({ value: `${typedYear}-${pad(m + 1)}`, detail: "" });
  }
  const seen = new Set();
  return candidates.filter(({ value }) => value.startsWith(prefix) && !seen.has(value) && seen.add(value));
};

/** Values for `key:` (typed as `typedKey`) matching `prefix`, as suggestions. */
const valueSuggestions = (kind, typedKey, negate, prefix, vocabulary, now, limit) => {
  const make = (value, label, detail) => ({
    insert: `${negate}${typedKey}:${quoted(value)} `,
    label: `${typedKey}:${label}`,
    detail,
    kind: "value",
  });
  const typed = normalize(prefix);
  if (kind === "date") return dateValues(prefix, now).map(({ value, detail }) => make(value, value, detail));
  if (STATIC_VALUES[kind]) {
    return STATIC_VALUES[kind]
      .filter(({ value }) => value.startsWith(typed))
      .map(({ value, detail }) => make(value, value, detail));
  }
  return rankValues(vocabulary?.[kind] ?? [], typed, limit).map(({ value, label }) => make(value, label, ""));
};

/** For a plain word: senders, places and tags containing it, as filters. */
const freeWordSuggestions = (word, vocabulary, limit) => {
  const typed = normalize(word);
  if (typed.length < MIN_FREE_WORD || !vocabulary) return [];
  const kinds = [
    ["author", "from"],
    ["folder", "in"],
    ["tags", "tag"],
  ];
  return kinds
    .flatMap(([kind, key]) =>
      rankValues(vocabulary[kind] ?? [], typed, FREE_PER_KIND, exactScore).map(({ value, label }) => ({
        insert: `${key}:${quoted(value)} `,
        label: `${key}:${label}`,
        detail: "",
        kind: "value",
      })),
    )
    .slice(0, limit);
};

/**
 * Suggestions for the word at `cursor` in `input`.
 * @returns {{start: number, end: number, items: {insert, label, detail, kind}[]}}
 *   Accepting an item replaces `input.slice(start, end)` with its `insert`.
 */
export const suggest = ({
  input,
  cursor = input.length,
  vocabulary = null,
  now = Date.now(),
  limit = SUGGESTION_LIMIT,
}) => {
  const { start, end, text } = tokenAt(input, cursor);
  const result = (items) => ({
    start,
    end,
    // Nothing to offer that is already there.
    items: items.filter((item) => item.insert.trim() !== text).slice(0, limit),
  });

  if (!text)
    return result(input.trim() ? [] : STARTERS.map((s) => ({ ...s, kind: s.insert.endsWith(" ") ? "value" : "key" })));

  const negate = text.length > 1 && text.startsWith("-") ? "-" : "";
  const body = text.slice(negate.length);
  const prefixed = body.match(/^([a-z]+):(.*)$/is);
  if (prefixed && prefixed[1].toLowerCase() in VALUES_OF) {
    const kind = VALUES_OF[prefixed[1].toLowerCase()];
    if (!kind) return result([]);
    return result(valueSuggestions(kind, prefixed[1], negate, unquote(prefixed[2]), vocabulary, now, limit));
  }
  if (prefixed || body.includes('"')) return result([]);

  const lower = body.toLowerCase();
  const keys = KEYS.filter(({ key }) => key.startsWith(lower)).map(({ key, detail }) => ({
    insert: `${negate}${key}:`,
    label: `${key}:`,
    detail,
    kind: "key",
  }));
  return result([...keys, ...(negate ? [] : freeWordSuggestions(body, vocabulary, limit))]);
};
