// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Scores every record of the index against a query: run per keystroke over up
// to ~100k records, so the per-record path uses plain loops and allocates
// nothing (see eslint.config.ts). Queries are compiled once per search.

import { normalize } from "./normalize.ts";
import {
  fuzzyScore,
  exactScore,
  fuzzyMatch,
  exactMatch,
  wildcardScore,
  wildcardMatch,
  isSubsequence,
  NO_MATCH,
  type Match,
} from "./fuzzy.ts";
import { createTopK } from "./top-k.ts";
import { placeOf, tagTextOf, type MessageRecord } from "./record.ts";
import { recency } from "./time.ts";
import { inDateRange, literalLength, searchesText, type HeaderField, type Query, type Term } from "./query.ts";
import type { BodyIndex, DocumentSet } from "./body-index.ts";

/** The fields a free word (no `key:`) is matched in. */
export const SEARCH_FIELDS = ["subject", "author", "recipients", "folder"] as const satisfies readonly HeaderField[];

// Tags are only searched with tag:, so free words keep matching what a row shows first.
const FIELD_WEIGHTS: Readonly<Record<HeaderField, number>> = {
  subject: 1,
  author: 1,
  recipients: 0.7,
  folder: 0.5,
  tags: 1,
};

const RECENCY_MAX_BONUS = 24;
/** Messages in Trash or Junk (record.discarded) score this fraction: found, but below the rest. */
const DISCARDED_WEIGHT = 0.5;
const RECENCY_HALF_LIFE_DAYS = 30;

const FIELD_SEPARATOR = "\u0001";

/** A record's header fields, normalized, and all of them joined (`all`), for prefiltering. */
export type PreparedText = Readonly<Record<HeaderField | "all", string>>;

export interface PreparedEntry {
  readonly record: MessageRecord;
  readonly text: PreparedText;
}

/** Highlight positions per header field. */
export type Highlights = Readonly<Partial<Record<HeaderField, readonly number[]>>>;

export interface SearchResult {
  readonly record: MessageRecord;
  readonly score: number;
  readonly highlights: Highlights;
  /** The values of the terms that matched only in the text. */
  readonly bodyTerms: readonly string[];
}

export interface SearchOutcome {
  readonly total: number;
  readonly results: readonly SearchResult[];
  /** Every matching entry, for incremental narrowing. */
  readonly matched: readonly PreparedEntry[];
}

export interface SearchOptions {
  readonly now?: number;
  readonly limit?: number;
  readonly body?: BodyIndex | null;
}

/**
 * Attach the normalized search text of every field (and of all of them, for prefiltering) to a record.
 * The folder field holds the account name too ("work/inbox"), so `in:` finds either.
 */
export const prepare = (record: MessageRecord): PreparedEntry => {
  const subject = normalize(record.subject);
  const author = normalize(record.author);
  const recipients = normalize(record.recipients);
  const folder = normalize(placeOf(record));
  const tags = normalize(tagTextOf(record));
  const all = [subject, author, recipients, folder, tags].join(FIELD_SEPARATOR);
  return { record, text: { subject, author, recipients, folder, tags, all } };
};

const recencyBonus = (date: number, now: number): number =>
  RECENCY_MAX_BONUS * recency(date, now, RECENCY_HALF_LIFE_DAYS);

/** The header fields a term is matched in; none for body: terms. */
const fieldsOf = (term: Term): readonly HeaderField[] => {
  if (term.field === "any") return SEARCH_FIELDS;
  return term.field === "body" ? [] : [term.field];
};

/** How a term matches one field's text. */
const matcherOf = (term: Term): ((text: string) => Match | null) => {
  if (term.wildcard) return (text) => wildcardMatch(term.segments, text);
  return term.exact ? (text) => exactMatch(term.value, text) : (text) => fuzzyMatch(term.value, text);
};

/** Like matcherOf, the score only, or NO_MATCH. Allocation-free for all but wildcards: the hot path. */
const scorerOf = (term: Term): ((text: string) => number) => {
  if (term.wildcard) return (text) => wildcardScore(term.segments, text);
  return term.exact ? (text) => exactScore(term.value, text) : (text) => fuzzyScore(term.value, text);
};

/**
 * A function giving a term's best weighted score over its fields in a prepared
 * record's text, or NO_MATCH. Compiled once per search, called per record.
 */
const headerScorerOf = (term: Term): ((text: PreparedText) => number) => {
  const fields = fieldsOf(term);
  const weights = fields.map((field) => FIELD_WEIGHTS[field]);
  const score = scorerOf(term);
  return (text) => {
    let best = NO_MATCH;
    for (let i = 0; i < fields.length; i++) {
      const weighted = score(text[fields[i] ?? "all"]) * (weights[i] ?? 0);
      if (weighted > best) best = weighted;
    }
    return best;
  };
};

interface FieldHighlight {
  readonly field: HeaderField;
  readonly score: number;
  readonly positions: readonly number[];
}

/** The field and positions behind the header score, for highlighting. */
const termHighlight = (term: Term, text: PreparedText): FieldHighlight | null => {
  const match = matcherOf(term);
  return fieldsOf(term).reduce<FieldHighlight | null>((best, field) => {
    const found = match(text[field]);
    if (!found) return best;
    const score = found.score * FIELD_WEIGHTS[field];
    return !best || score > best.score ? { field, score, positions: found.positions } : best;
  }, null);
};

/** A cheap test on all header fields at once that rules out most records a term cannot match. */
const prefilterOf = (term: Term): ((all: string) => boolean) => {
  if (term.wildcard) return (all) => term.segments.every((segment) => all.includes(segment));
  return term.exact ? (all) => all.includes(term.value) : (all) => isSubsequence(term.value, all);
};

const isBodyTerm = (term: Term): boolean => term.field === "body";

const isExcludedBy = (term: Term, text: PreparedText): boolean =>
  fieldsOf(term).some((field) =>
    term.wildcard ? wildcardMatch(term.segments, text[field]) !== null : text[field].includes(term.value),
  );

/** A match in the text only scores this much per character: below most header matches. */
const BODY_SCORE_PER_CHAR = 8;

/** The documents of `body` matching `term`, or null where the text is not searched or nothing matches. */
const bodySetOf = (body: BodyIndex | null, term: Term): DocumentSet | null =>
  body && searchesText(term) ? body.match(term) : null;

const inText = (set: DocumentSet, doc: number): boolean => doc >= 0 && set[doc] === 1;

/**
 * A positive term, compiled: `headers(text)` scores it in the header fields
 * (null for body: terms), `prefilter(all)` rules records out cheaply, and
 * `bodySet` (or null) holds the documents whose text it matches, worth `bodyScore`.
 */
interface PositiveTerm {
  readonly headers: ((text: PreparedText) => number) | null;
  readonly prefilter: (all: string) => boolean;
  readonly bodySet: DocumentSet | null;
  readonly bodyScore: number;
}

/** A negative term, compiled: whether it excludes a record (its text, and its document number or -1). */
type NegativeTerm = (text: PreparedText, doc: number) => boolean;

const compilePositive = (term: Term, body: BodyIndex | null): PositiveTerm => ({
  headers: isBodyTerm(term) ? null : headerScorerOf(term),
  prefilter: prefilterOf(term),
  bodySet: bodySetOf(body, term),
  bodyScore: literalLength(term) * BODY_SCORE_PER_CHAR,
});

/** A negative term, compiled; null if it can exclude nothing. */
const compileNegative = (term: Term, body: BodyIndex | null): NegativeTerm | null => {
  if (!isBodyTerm(term)) return (text) => isExcludedBy(term, text);
  const set = bodySetOf(body, term);
  return set ? (_text, doc) => inText(set, doc) : null;
};

/** Whether a record's document number in the body index is needed to score it. */
const needsDocument = (
  terms: readonly Term[],
  positive: readonly PositiveTerm[],
  wantsAttachments: boolean | undefined,
): boolean =>
  wantsAttachments !== undefined ||
  positive.some(({ bodySet }) => bodySet) ||
  terms.some((term) => term.negate && isBodyTerm(term));

const noMatch = (): number => NO_MATCH;

/**
 * Turn a parsed query into a function scoring a prepared record, or returning NO_MATCH.
 * With a body index, a free word matches if it is in the headers or in the text;
 * a body: term only in the text.
 */
const compileQuery = (
  { terms, flags, dates, has }: Query,
  body: BodyIndex | null,
): ((entry: PreparedEntry) => number) => {
  const flagEntries = Object.entries(flags) as readonly (readonly [keyof MessageRecord, boolean])[];
  // has:attachment is known from reading the text, so not without a body index.
  const wantsAttachments = has.attachment;
  if (wantsAttachments !== undefined && !body) return noMatch;
  const positive = terms.filter((term) => !term.negate).map((term) => compilePositive(term, body));
  // A body: term that no text matches (or with no body index) matches nothing.
  if (positive.some(({ headers, bodySet }) => !headers && !bodySet)) return noMatch;
  const negative = terms
    .filter((term) => term.negate)
    .map((term) => compileNegative(term, body))
    .filter((excludes) => excludes !== null);
  const docOf =
    body && needsDocument(terms, positive, wantsAttachments)
      ? (record: MessageRecord) => body.docOf(record.headerMessageId)
      : () => -1;
  const attachmentsMatch =
    wantsAttachments === undefined || !body
      ? () => true
      : (doc: number) => doc >= 0 && body.hasAttachments(doc) === wantsAttachments;

  return ({ record, text }) => {
    if (!flagsMatch(flagEntries, record) || (dates.length && !inDateRange(dates, record.date))) return NO_MATCH;
    if (!passesHeaderPrefilters(positive, text.all)) return NO_MATCH;
    const doc = docOf(record);
    if (!attachmentsMatch(doc) || isExcluded(negative, text, doc)) return NO_MATCH;
    return totalScore(positive, text, doc);
  };
};

// The helpers below run per record and search: plain loops, no allocations.

/** Whether a record has every flag value in `flagEntries` ([flag, value] pairs). */
const flagsMatch = (
  flagEntries: readonly (readonly [keyof MessageRecord, boolean])[],
  record: MessageRecord,
): boolean => {
  for (const [flag, value] of flagEntries) if (record[flag] !== value) return false;
  return true;
};

/** Terms that can only match in the headers must pass the prefilter there. */
const passesHeaderPrefilters = (positive: readonly PositiveTerm[], all: string): boolean => {
  for (const term of positive) if (!term.bodySet && !term.prefilter(all)) return false;
  return true;
};

/** Whether one of the compiled negative terms excludes the record. */
const isExcluded = (negative: readonly NegativeTerm[], text: PreparedText, doc: number): boolean => {
  for (const excludes of negative) if (excludes(text, doc)) return true;
  return false;
};

/** A positive term's score in the headers, else in the text (document `doc`), else NO_MATCH. */
const positiveScore = (
  { headers, prefilter, bodySet, bodyScore }: PositiveTerm,
  text: PreparedText,
  doc: number,
): number => {
  // Without a body set the prefilter has passed already (passesHeaderPrefilters).
  const inHeaders = headers && (!bodySet || prefilter(text.all)) ? headers(text) : NO_MATCH;
  if (inHeaders !== NO_MATCH) return inHeaders;
  return bodySet && inText(bodySet, doc) ? bodyScore : NO_MATCH;
};

/** The sum of all positive terms' scores, or NO_MATCH if one of them does not match. */
const totalScore = (positive: readonly PositiveTerm[], text: PreparedText, doc: number): number => {
  let total = 0;
  for (const term of positive) {
    const score = positiveScore(term, text, doc);
    if (score === NO_MATCH) return NO_MATCH;
    total += score;
  }
  return total;
};

/** Highlights in the header fields, and the terms that only matched the text. */
const highlightsOf = (
  text: PreparedText,
  terms: readonly Term[],
): { readonly highlights: Highlights; readonly bodyTerms: readonly string[] } =>
  terms
    .filter((term) => !term.negate)
    .reduce<{ readonly highlights: Highlights; readonly bodyTerms: readonly string[] }>(
      ({ highlights, bodyTerms }, term) => {
        const hit = isBodyTerm(term) ? null : termHighlight(term, text);
        if (!hit) return { highlights, bodyTerms: [...bodyTerms, term.value] };
        const positions = [...new Set([...(highlights[hit.field] ?? []), ...hit.positions])].sort((a, b) => a - b);
        return { highlights: { ...highlights, [hit.field]: positions }, bodyTerms };
      },
      { highlights: {}, bodyTerms: [] },
    );

interface Ranked {
  readonly entry: PreparedEntry;
  readonly score: number;
}

const byScoreThenDate = (a: Ranked, b: Ranked): number =>
  b.score - a.score || b.entry.record.date - a.entry.record.date;

/** Search prepared records. `body` is an optional body index (core/body-index.ts) to look words up in the message text too. */
export const search = (
  prepared: readonly PreparedEntry[],
  query: Query,
  { now = Date.now(), limit = 50, body = null }: SearchOptions = {},
): SearchOutcome => {
  const scoreOf = compileQuery(query, body);
  const top = createTopK(limit, byScoreThenDate);
  const matched: PreparedEntry[] = [];
  for (const entry of prepared) {
    const score = scoreOf(entry);
    if (score === NO_MATCH) continue;
    matched.push(entry);
    const total = score + recencyBonus(entry.record.date, now);
    top.offer({ entry, score: entry.record.discarded ? total * DISCARDED_WEIGHT : total });
  }
  return {
    total: matched.length,
    matched,
    results: top.items().map(({ entry, score }) => ({
      record: entry.record,
      score,
      ...highlightsOf(entry.text, query.terms),
    })),
  };
};
