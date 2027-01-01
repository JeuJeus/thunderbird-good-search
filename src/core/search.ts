// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Scores every record of the index against a query: run per keystroke over up
// to ~100k records, so the per-record path uses plain loops and allocates
// nothing (see eslint.config.ts). Queries are compiled once per search.

import { fold, foldOrigins, unfoldPositions } from "./normalize.ts";
import {
  fuzzyScore,
  exactScore,
  fuzzyMatch,
  exactMatch,
  wildcardScore,
  wildcardMatch,
  isSubsequence,
  maxScore,
  NO_MATCH,
  type Match,
} from "./fuzzy.ts";
import { createTopK, type TopK } from "./top-k.ts";
import { placeOf, tagTextOf, type MessageRecord } from "./record.ts";
import { recency } from "./time.ts";
import { inDateRange, literalLength, searchesText, type HeaderField, type Query, type Term } from "./query.ts";
import type { BodyIndex, DocumentSet } from "./body-index.ts";
import { isCheckablePhrase } from "./phrase.ts";
import { DEFAULT_SORT, type Sort } from "./sort.ts";

/** Every header field a record is prepared with. */
const HEADER_FIELDS = ["subject", "author", "recipients", "folder", "tags"] as const satisfies readonly HeaderField[];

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

/** A record's header fields, folded (see fold() in normalize.ts), and all of them joined (`all`), for prefiltering. */
export type PreparedText = Readonly<Record<HeaderField | "all", string>>;

export interface PreparedEntry {
  readonly record: MessageRecord;
  readonly text: PreparedText;
  /** For fields whose folded text is longer than the original (a ß in it): see foldOrigins(). */
  readonly origins?: Readonly<Partial<Record<HeaderField, readonly number[]>>>;
}

/** Highlight positions per header field. */
export type Highlights = Readonly<Partial<Record<HeaderField, readonly number[]>>>;

export interface SearchResult {
  readonly record: MessageRecord;
  readonly score: number;
  readonly highlights: Highlights;
  /** The values of the terms that matched only in the text. */
  readonly bodyTerms: readonly string[];
  /**
   * Those of them that are quoted phrases of several words: the body index
   * only knows the words are there, so whether they stand together is checked
   * against the text afterwards (core/phrase.ts).
   */
  readonly bodyPhrases: readonly string[];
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
  /** The order of `results` (by default the best matches first); `total` and `matched` are the same in any. */
  readonly sort?: Sort;
}

/**
 * Attach the normalized search text of every field (and of all of them, for prefiltering) to a record.
 * The folder field holds the account name too ("work/inbox"), so `in:` finds either.
 */
export const prepare = (record: MessageRecord): PreparedEntry => {
  const raw: Readonly<Record<HeaderField, string>> = {
    subject: record.subject,
    author: record.author,
    recipients: record.recipients,
    folder: placeOf(record),
    tags: tagTextOf(record),
  };
  const { subject, author, recipients, folder, tags } = {
    subject: fold(raw.subject),
    author: fold(raw.author),
    recipients: fold(raw.recipients),
    folder: fold(raw.folder),
    tags: fold(raw.tags),
  };
  const all = [subject, author, recipients, folder, tags].join(FIELD_SEPARATOR);
  const text = { subject, author, recipients, folder, tags, all };
  const origins = Object.fromEntries(
    HEADER_FIELDS.map((field) => [field, foldOrigins(raw[field])] as const).filter(([, found]) => found),
  );
  return Object.keys(origins).length ? { record, text, origins } : { record, text };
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
  /** Whether it matches in some header field, as `headers` would score it; null for body: terms. */
  readonly inHeaders: ((text: PreparedText) => boolean) | null;
  /** No record scores higher on this term. */
  readonly bound: number;
  readonly prefilter: (all: string) => boolean;
  readonly bodySet: DocumentSet | null;
  readonly bodyScore: number;
}

/** A negative term, compiled: whether it excludes a record (its text, and its document number or -1). */
type NegativeTerm = (text: PreparedText, doc: number) => boolean;

/** Whether a term matches a field's text at all: where its scorer gives something other than NO_MATCH. */
const testerOf = (term: Term): ((text: string) => boolean) => {
  if (term.wildcard) return (text) => wildcardMatch(term.segments, text) !== null;
  return term.exact ? (text) => text.includes(term.value) : (text) => isSubsequence(term.value, text);
};

const headerTesterOf = (term: Term): ((text: PreparedText) => boolean) => {
  const fields = fieldsOf(term);
  const test = testerOf(term);
  return (text) => {
    for (const field of fields) if (test(text[field])) return true;
    return false;
  };
};

/** The highest weighted score a term can get in the header fields. */
const headerBoundOf = (term: Term): number =>
  maxScore(term.wildcard ? term.segments.join("") : term.value) *
  Math.max(...fieldsOf(term).map((field) => FIELD_WEIGHTS[field]));

const compilePositive = (term: Term, body: BodyIndex | null): PositiveTerm => {
  const bodyTerm = isBodyTerm(term);
  const bodySet = bodySetOf(body, term);
  const bodyScore = literalLength(term) * BODY_SCORE_PER_CHAR;
  return {
    headers: bodyTerm ? null : headerScorerOf(term),
    inHeaders: bodyTerm ? null : headerTesterOf(term),
    bound: Math.max(bodyTerm ? NO_MATCH : headerBoundOf(term), bodySet ? bodyScore : NO_MATCH),
    prefilter: prefilterOf(term),
    bodySet,
    bodyScore,
  };
};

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

/**
 * A query, compiled. `admit` runs the tests that need no scoring and gives the
 * record's document number, or REJECTED. Then `score` scores an admitted
 * record, or NO_MATCH; for one that cannot rank, `matches` only says whether
 * it matches. No record scores more than `bound`.
 */
interface CompiledQuery {
  readonly bound: number;
  readonly admit: (entry: PreparedEntry) => number;
  readonly score: (text: PreparedText, doc: number) => number;
  readonly matches: (text: PreparedText, doc: number) => boolean;
}

const REJECTED = -2;

const MATCHES_NOTHING: CompiledQuery = {
  bound: NO_MATCH,
  admit: () => REJECTED,
  score: () => NO_MATCH,
  matches: () => false,
};

/**
 * Compile a parsed query once per search, to run per record.
 * With a body index, a free word matches if it is in the headers or in the text;
 * a body: term only in the text.
 */
const compileQuery = ({ terms, flags, dates, has }: Query, body: BodyIndex | null): CompiledQuery => {
  const flagEntries = Object.entries(flags) as readonly (readonly [keyof MessageRecord, boolean])[];
  // has:attachment is known from reading the text, so not without a body index.
  const wantsAttachments = has.attachment;
  if (wantsAttachments !== undefined && !body) return MATCHES_NOTHING;
  const positive = terms.filter((term) => !term.negate).map((term) => compilePositive(term, body));
  // A body: term that no text matches (or with no body index) matches nothing.
  if (positive.some(({ headers, bodySet }) => !headers && !bodySet)) return MATCHES_NOTHING;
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

  return {
    bound: positive.reduce((sum, term) => sum + term.bound, 0),
    admit: ({ record, text }) => {
      if (!flagsMatch(flagEntries, record) || (dates.length && !inDateRange(dates, record.date))) return REJECTED;
      if (!passesHeaderPrefilters(positive, text.all)) return REJECTED;
      const doc = docOf(record);
      return !attachmentsMatch(doc) || isExcluded(negative, text, doc) ? REJECTED : doc;
    },
    score: (text, doc) => totalScore(positive, text, doc),
    matches: (text, doc) => allMatch(positive, text, doc),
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

/** Whether every positive term matches, where totalScore would score it: the same, without scoring. */
const allMatch = (positive: readonly PositiveTerm[], text: PreparedText, doc: number): boolean => {
  for (const { inHeaders, bodySet } of positive) {
    if (!inHeaders?.(text) && !(bodySet && inText(bodySet, doc))) return false;
  }
  return true;
};

/** Highlights in the header fields, and the terms that only matched the text. */
const highlightsOf = (
  { text, origins }: PreparedEntry,
  terms: readonly Term[],
): { readonly highlights: Highlights; readonly bodyTerms: readonly string[] } =>
  terms
    .filter((term) => !term.negate)
    .reduce<{ readonly highlights: Highlights; readonly bodyTerms: readonly string[] }>(
      ({ highlights, bodyTerms }, term) => {
        const hit = isBodyTerm(term) ? null : termHighlight(term, text);
        if (!hit) return { highlights, bodyTerms: [...bodyTerms, term.value] };
        const found = unfoldPositions(hit.positions, origins?.[hit.field] ?? null);
        const positions = [...new Set([...(highlights[hit.field] ?? []), ...found])].sort((a, b) => a - b);
        return { highlights: { ...highlights, [hit.field]: positions }, bodyTerms };
      },
      { highlights: {}, bodyTerms: [] },
    );

interface Ranked {
  readonly entry: PreparedEntry;
  readonly score: number;
}

/** A Ranked filled in per record, to ask the top-k without allocating. */
interface Probe {
  entry: PreparedEntry;
  score: number;
}

const byScoreThenDate = (a: Ranked, b: Ranked): number =>
  b.score - a.score || b.entry.record.date - a.entry.record.date;

/** Oldest first; same dates by id, so the order is stable. */
const byDate = (a: Ranked, b: Ranked): number =>
  a.entry.record.date - b.entry.record.date || a.entry.record.id - b.entry.record.id;

/** How results rank for each sort (negative = a first). */
const COMPARATORS: Readonly<Record<Sort, (a: Ranked, b: Ranked) => number>> = {
  relevance: byScoreThenDate,
  newest: (a, b) => byDate(b, a),
  oldest: byDate,
};

const weightOf = (record: MessageRecord): number => (record.discarded ? DISCARDED_WEIGHT : 1);

/** A record's ranking score from its match score: recent mail up, Trash and Junk down. */
const scoreOf = ({ record }: PreparedEntry, match: number, now: number): number =>
  (match + recencyBonus(record.date, now)) * weightOf(record);

/** The kept records as results, with highlights and the phrases to check in their text. */
const resultsOf = (kept: readonly Ranked[], query: Query): readonly SearchResult[] => {
  const phrases = new Set(
    query.terms.filter((term) => !term.negate && term.exact && isCheckablePhrase(term.value)).map(({ value }) => value),
  );
  return kept.map(({ entry, score }) => {
    const found = highlightsOf(entry, query.terms);
    return {
      record: entry.record,
      score,
      ...found,
      bodyPhrases: found.bodyTerms.filter((value) => phrases.has(value)),
    };
  });
};

/**
 * Score the records that match and offer them to `top`: all that match, in
 * `matched`. A record that cannot rank even with its best possible score is
 * only matched, not scored.
 */
/**
 * Whether to walk `prepared` from its end, so that what `sort` ranks first
 * comes early: the newest mail (by relevance too, which favours recent mail),
 * or the oldest. The first kept results then rule out most of the rest
 * unscored. The index runs in the order mail was added, often a folder oldest
 * first, and its ends tell which way. Walking backwards keeps the memory
 * order; a sorted copy would not, and searching it is slower than scoring more.
 */
const walksBackward = (prepared: readonly PreparedEntry[], sort: Sort): boolean => {
  const first = prepared[0]?.record.date ?? 0;
  const last = prepared.at(-1)?.record.date ?? 0;
  return sort === "oldest" ? last < first : last > first;
};

const rank = (
  prepared: readonly PreparedEntry[],
  compiled: CompiledQuery,
  top: TopK<Ranked>,
  { now, sort }: { readonly now: number; readonly sort: Sort },
): readonly PreparedEntry[] => {
  const matched: PreparedEntry[] = [];
  const first = prepared[0];
  if (!first) return matched;
  const best: Probe = { entry: first, score: 0 };
  const count = prepared.length;
  const backward = walksBackward(prepared, sort);
  // Only relevance ranks by score, so only it needs the best score a record can get to rule it out.
  const byScore = sort === "relevance";
  for (let i = 0; i < count; i++) {
    const entry = prepared[backward ? count - 1 - i : i] ?? first;
    const doc = compiled.admit(entry);
    if (doc === REJECTED) continue;
    best.entry = entry;
    best.score = byScore ? scoreOf(entry, compiled.bound, now) : NO_MATCH;
    if (!top.admits(best)) {
      if (compiled.matches(entry.text, doc)) matched.push(entry);
      continue;
    }
    const score = compiled.score(entry.text, doc);
    if (score === NO_MATCH) continue;
    matched.push(entry);
    top.offer({ entry, score: scoreOf(entry, score, now) });
  }
  return matched;
};

/** Search prepared records. `body` is an optional body index (core/body-index.ts) to look words up in the message text too. */
export const search = (
  prepared: readonly PreparedEntry[],
  query: Query,
  { now = Date.now(), limit = 50, body = null, sort = DEFAULT_SORT }: SearchOptions = {},
): SearchOutcome => {
  const top = createTopK(limit, COMPARATORS[sort]);
  const matched = rank(prepared, compileQuery(query, body), top, { now, sort });
  return { total: matched.length, matched, results: resultsOf(top.items(), query) };
};
