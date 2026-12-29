// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalize } from "./normalize.js";
import {
  fuzzyScore,
  exactScore,
  fuzzyMatch,
  exactMatch,
  wildcardScore,
  wildcardMatch,
  isSubsequence,
  NO_MATCH,
} from "./fuzzy.js";
import { createTopK } from "./top-k.js";
import { placeOf, tagTextOf } from "./record.js";
import { recency } from "./time.js";
import { inDateRange, literalLength, searchesText } from "./query.js";

export const SEARCH_FIELDS = ["subject", "author", "recipients", "folder"];

// Tags are only searched with tag:, so free words keep matching what a row shows first.
const FIELD_WEIGHTS = { subject: 1, author: 1, recipients: 0.7, folder: 0.5, tags: 1 };

const RECENCY_MAX_BONUS = 24;
/** Messages in Trash or Junk (record.discarded) score this fraction: found, but below the rest. */
const DISCARDED_WEIGHT = 0.5;
const RECENCY_HALF_LIFE_DAYS = 30;

const FIELD_SEPARATOR = "\u0001";

/**
 * Attach the normalized search text of every field (and of all of them, for prefiltering) to a record.
 * The folder field holds the account name too ("work/inbox"), so `in:` finds either.
 */
export const prepare = (record) => {
  const subject = normalize(record.subject);
  const author = normalize(record.author);
  const recipients = normalize(record.recipients);
  const folder = normalize(placeOf(record));
  const tags = normalize(tagTextOf(record));
  const all = [subject, author, recipients, folder, tags].join(FIELD_SEPARATOR);
  return { record, text: { subject, author, recipients, folder, tags, all } };
};

const recencyBonus = (date, now) => {
  return RECENCY_MAX_BONUS * recency(date, now, RECENCY_HALF_LIFE_DAYS);
};

const fieldsOf = (term) => (term.field === "any" ? SEARCH_FIELDS : [term.field]);

/** How a term matches one field's text: `(text) => {score, positions} | null`. */
const matcherOf = (term) => {
  if (term.wildcard) return (text) => wildcardMatch(term.segments, text);
  return term.exact ? (text) => exactMatch(term.value, text) : (text) => fuzzyMatch(term.value, text);
};

/** Like matcherOf, the score only, or NO_MATCH. Allocation-free for all but wildcards: the hot path. */
const scorerOf = (term) => {
  if (term.wildcard) return (text) => wildcardScore(term.segments, text);
  return term.exact ? (text) => exactScore(term.value, text) : (text) => fuzzyScore(term.value, text);
};

/**
 * A function giving a term's best weighted score over its fields in a prepared
 * record's text, or NO_MATCH. Compiled once per search, called per record.
 */
const headerScorerOf = (term) => {
  const fields = fieldsOf(term);
  const weights = fields.map((field) => FIELD_WEIGHTS[field]);
  const score = scorerOf(term);
  return (text) => {
    let best = NO_MATCH;
    for (let i = 0; i < fields.length; i++) {
      const weighted = score(text[fields[i]]) * weights[i];
      if (weighted > best) best = weighted;
    }
    return best;
  };
};

/** The field and positions behind the header score, for highlighting. */
const termHighlight = (term, text) => {
  const match = matcherOf(term);
  let best = null;
  for (const field of fieldsOf(term)) {
    const found = match(text[field]);
    if (found && (!best || found.score * FIELD_WEIGHTS[field] > best.score)) {
      best = { field, score: found.score * FIELD_WEIGHTS[field], positions: found.positions };
    }
  }
  return best;
};

/** A cheap test on all header fields at once that rules out most records a term cannot match. */
const prefilterOf = (term) => {
  if (term.wildcard) return (all) => term.segments.every((segment) => all.includes(segment));
  return term.exact ? (all) => all.includes(term.value) : (all) => isSubsequence(term.value, all);
};

const isBodyTerm = (term) => term.field === "body";

const isExcludedBy = (term, text) =>
  fieldsOf(term).some((field) =>
    term.wildcard ? wildcardMatch(term.segments, text[field]) !== null : text[field].includes(term.value),
  );

/** A match in the text only scores this much per character: below most header matches. */
const BODY_SCORE_PER_CHAR = 8;

/** The documents of `body` matching `term`, or null where the text is not searched or nothing matches. */
const bodySetOf = (body, term) => {
  return body && searchesText(term) ? body.match(term) : null;
};

const inText = (set, doc) => doc >= 0 && set[doc] === 1;

/**
 * A positive term, compiled: `headers(text)` scores it in the header fields
 * (null for body: terms), `prefilter(all)` rules records out cheaply, and
 * `bodySet` (or null) holds the documents whose text it matches, worth `bodyScore`.
 */
const compilePositive = (term, body) => ({
  headers: isBodyTerm(term) ? null : headerScorerOf(term),
  prefilter: prefilterOf(term),
  bodySet: bodySetOf(body, term),
  bodyScore: literalLength(term) * BODY_SCORE_PER_CHAR,
});

/** A negative term, compiled to `(text, doc) => excluded`; null if it can exclude nothing. */
const compileNegative = (term, body) => {
  if (!isBodyTerm(term)) return (text) => isExcludedBy(term, text);
  const set = bodySetOf(body, term);
  return set ? (_text, doc) => inText(set, doc) : null;
};

/** Whether a record's document number in the body index is needed to score it. */
const needsDocument = (terms, positive, wantsAttachments) =>
  wantsAttachments !== undefined ||
  positive.some(({ bodySet }) => bodySet) ||
  terms.some((term) => term.negate && isBodyTerm(term));

/**
 * Turn a parsed query into a function scoring a prepared record, or returning NO_MATCH.
 * With a body index, a free word matches if it is in the headers or in the text;
 * a body: term only in the text.
 */
const compileQuery = ({ terms, flags, dates = [], has = {} }, body) => {
  const flagEntries = Object.entries(flags);
  // has:attachment is known from reading the text, so not without a body index.
  const wantsAttachments = has.attachment;
  if (wantsAttachments !== undefined && !body) return () => NO_MATCH;
  const positive = terms.filter((term) => !term.negate).map((term) => compilePositive(term, body));
  // A body: term that no text matches (or with no body index) matches nothing.
  if (positive.some(({ headers, bodySet }) => !headers && !bodySet)) return () => NO_MATCH;
  const negative = terms
    .filter((term) => term.negate)
    .map((term) => compileNegative(term, body))
    .filter(Boolean);
  const usesText = body !== null && needsDocument(terms, positive, wantsAttachments);

  const docOf = usesText ? (record) => body.docOf(record.headerMessageId) : () => -1;
  const attachmentsMatch =
    wantsAttachments === undefined ? () => true : (doc) => doc >= 0 && body.hasAttachments(doc) === wantsAttachments;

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
const flagsMatch = (flagEntries, record) => {
  for (let i = 0; i < flagEntries.length; i++) if (record[flagEntries[i][0]] !== flagEntries[i][1]) return false;
  return true;
};

/** Terms that can only match in the headers must pass the prefilter there. */
const passesHeaderPrefilters = (positive, all) => {
  for (let i = 0; i < positive.length; i++) if (!positive[i].bodySet && !positive[i].prefilter(all)) return false;
  return true;
};

/** Whether one of the compiled negative terms excludes the record. */
const isExcluded = (negative, text, doc) => {
  for (let i = 0; i < negative.length; i++) if (negative[i](text, doc)) return true;
  return false;
};

/** A positive term's score in the headers, else in the text (document `doc`), else NO_MATCH. */
const positiveScore = ({ headers, prefilter, bodySet, bodyScore }, text, doc) => {
  // Without a body set the prefilter has passed already (passesHeaderPrefilters).
  const inHeaders = headers && (!bodySet || prefilter(text.all)) ? headers(text) : NO_MATCH;
  if (inHeaders !== NO_MATCH) return inHeaders;
  return bodySet && inText(bodySet, doc) ? bodyScore : NO_MATCH;
};

/** The sum of all positive terms' scores, or NO_MATCH if one of them does not match. */
const totalScore = (positive, text, doc) => {
  let total = 0;
  for (let i = 0; i < positive.length; i++) {
    const score = positiveScore(positive[i], text, doc);
    if (score === NO_MATCH) return NO_MATCH;
    total += score;
  }
  return total;
};

/** Highlights in the header fields, and the terms that only matched the text. */
const highlightsOf = (text, terms) => {
  const highlights = {};
  const bodyTerms = [];
  for (const term of terms) {
    if (term.negate) continue;
    const hit = isBodyTerm(term) ? null : termHighlight(term, text);
    if (!hit) {
      bodyTerms.push(term.value);
      continue;
    }
    highlights[hit.field] = [...new Set([...(highlights[hit.field] ?? []), ...hit.positions])].sort((a, b) => a - b);
  }
  return { highlights, bodyTerms };
};

const byScoreThenDate = (a, b) => b.score - a.score || b.entry.record.date - a.entry.record.date;

/**
 * Search prepared records. `body` is an optional body index (core/body-index.js)
 * to look words up in the message text too.
 * @returns {{total: number, results: {record, score, highlights, bodyTerms}[], matched: object[]}}
 *   `matched` holds every matching prepared entry, for incremental narrowing.
 *   `bodyTerms` are the values of the terms that matched only in the text.
 */
export const search = (prepared, query, { now = Date.now(), limit = 50, body = null } = {}) => {
  const scoreOf = compileQuery(query, body);
  const top = createTopK(limit, byScoreThenDate);
  const matched = [];
  for (const entry of prepared) {
    const score = scoreOf(entry);
    if (score !== NO_MATCH) {
      matched.push(entry);
      const total = score + recencyBonus(entry.record.date, now);
      top.offer({ entry, score: entry.record.discarded ? total * DISCARDED_WEIGHT : total });
    }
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
