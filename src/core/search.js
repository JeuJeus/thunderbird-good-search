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
import { inDateRange } from "./query.js";

export const SEARCH_FIELDS = ["subject", "author", "recipients", "folder"];

// Tags are only searched with tag:, so free words keep matching what a row shows first.
const FIELD_WEIGHTS = { subject: 1, author: 1, recipients: 0.7, folder: 0.5, tags: 1 };

const RECENCY_MAX_BONUS = 24;
/** Messages in Trash or Junk (record.discarded) score this fraction: found, but below the rest. */
const DISCARDED_WEIGHT = 0.5;
const RECENCY_HALF_LIFE_DAYS = 30;
const DAY_MS = 86_400_000;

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
  const ageDays = Math.max(0, (now - date) / DAY_MS);
  return RECENCY_MAX_BONUS * 2 ** (-ageDays / RECENCY_HALF_LIFE_DAYS);
};

const fieldsOf = (term) => (term.field === "any" ? SEARCH_FIELDS : [term.field]);

/** Best weighted score of a term over its fields, or NO_MATCH. Allocation-free hot path. */
const termScore = (term, text) => {
  const score = term.wildcard
    ? (_, fieldText) => wildcardScore(term.segments, fieldText)
    : term.exact
      ? exactScore
      : fuzzyScore;
  let best = NO_MATCH;
  for (const field of fieldsOf(term)) {
    const s = score(term.value, text[field]) * FIELD_WEIGHTS[field];
    if (s > best) best = s;
  }
  return best;
};

/** The field and positions behind termScore's result, for highlighting. */
const termHighlight = (term, text) => {
  const match = term.wildcard
    ? (_, fieldText) => wildcardMatch(term.segments, fieldText)
    : term.exact
      ? exactMatch
      : fuzzyMatch;
  let best = null;
  for (const field of fieldsOf(term)) {
    const m = match(term.value, text[field]);
    if (m && (!best || m.score * FIELD_WEIGHTS[field] > best.score)) {
      best = { field, score: m.score * FIELD_WEIGHTS[field], positions: m.positions };
    }
  }
  return best;
};

const isBodyTerm = (term) => term.field === "body";

const isExcludedBy = (term, text) =>
  fieldsOf(term).some((field) =>
    term.wildcard ? wildcardMatch(term.segments, text[field]) !== null : text[field].includes(term.value),
  );

/** The characters of a term that have to match: its value without wildcards. */
const literalLength = (term) => (term.wildcard ? term.segments.join("").length : term.value.length);

/** Free words shorter than this are not looked up in the message text: they would match nearly everything. */
export const MIN_FREE_BODY_TERM = 3;
/** A match in the text only scores this much per character: below most header matches. */
const BODY_SCORE_PER_CHAR = 8;

/** The documents of `body` matching `term`, or null where the text is not searched or nothing matches. */
const bodySetOf = (body, term) => {
  if (!body) return null;
  if (isBodyTerm(term) || (term.field === "any" && literalLength(term) >= MIN_FREE_BODY_TERM)) return body.match(term);
  return null;
};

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
  const positive = terms.filter((term) => !term.negate);
  const negative = terms.filter((term) => term.negate && (!isBodyTerm(term) || body));
  const bodySets = positive.map((term) => bodySetOf(body, term));
  if (positive.some((term, i) => isBodyTerm(term) && !bodySets[i])) return () => NO_MATCH;
  const negativeSets = negative.map((term) => (isBodyTerm(term) ? bodySetOf(body, term) : null));
  const bodyScores = positive.map((term) => literalLength(term) * BODY_SCORE_PER_CHAR);
  const mightMatch = (term, all) => {
    if (term.wildcard) return term.segments.every((segment) => all.includes(segment));
    return term.exact ? all.includes(term.value) : isSubsequence(term.value, all);
  };
  const inText = (set, doc) => set !== null && doc >= 0 && set[doc] === 1;
  const usesText = bodySets.some(Boolean) || negativeSets.some(Boolean) || wantsAttachments !== undefined;

  return (entry) => {
    const { record, text } = entry;
    for (let i = 0; i < flagEntries.length; i++) {
      if (record[flagEntries[i][0]] !== flagEntries[i][1]) return NO_MATCH;
    }
    if (dates.length && !inDateRange(dates, record.date)) return NO_MATCH;
    for (let i = 0; i < positive.length; i++) {
      if (!bodySets[i] && !mightMatch(positive[i], text.all)) return NO_MATCH;
    }
    const doc = usesText ? body.docOf(record.headerMessageId) : -1;
    if (wantsAttachments !== undefined && (doc < 0 || body.hasAttachments(doc) !== wantsAttachments)) return NO_MATCH;
    for (let i = 0; i < negative.length; i++) {
      if (
        negativeSets[i] ? inText(negativeSets[i], doc) : !isBodyTerm(negative[i]) && isExcludedBy(negative[i], text)
      ) {
        return NO_MATCH;
      }
    }
    let total = 0;
    for (let i = 0; i < positive.length; i++) {
      const term = positive[i];
      let s = isBodyTerm(term) || !mightMatch(term, text.all) ? NO_MATCH : termScore(term, text);
      if (s === NO_MATCH) {
        if (!inText(bodySets[i], doc)) return NO_MATCH;
        s = bodyScores[i];
      }
      total += s;
    }
    return total;
  };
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
