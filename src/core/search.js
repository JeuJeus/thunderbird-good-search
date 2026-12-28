// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalize } from "./normalize.js";
import { fuzzyScore, exactScore, fuzzyMatch, exactMatch, isSubsequence, NO_MATCH } from "./fuzzy.js";
import { createTopK } from "./top-k.js";

export const SEARCH_FIELDS = ["subject", "author", "recipients", "folder"];

const FIELD_WEIGHTS = { subject: 1, author: 1, recipients: 0.7, folder: 0.5 };

const RECENCY_MAX_BONUS = 24;
const RECENCY_HALF_LIFE_DAYS = 30;
const DAY_MS = 86_400_000;

const FIELD_SEPARATOR = "\u0001";

/** Attach the normalized search text of every field (and of all of them, for prefiltering) to a record. */
export const prepare = (record) => {
  const subject = normalize(record.subject);
  const author = normalize(record.author);
  const recipients = normalize(record.recipients);
  const folder = normalize(record.folder);
  const all = [subject, author, recipients, folder].join(FIELD_SEPARATOR);
  return { record, text: { subject, author, recipients, folder, all } };
};

const recencyBonus = (date, now) => {
  const ageDays = Math.max(0, (now - date) / DAY_MS);
  return RECENCY_MAX_BONUS * 2 ** (-ageDays / RECENCY_HALF_LIFE_DAYS);
};

const fieldsOf = (term) => (term.field === "any" ? SEARCH_FIELDS : [term.field]);

/** Best weighted score of a term over its fields, or NO_MATCH. Allocation-free hot path. */
const termScore = (term, text) => {
  const score = term.exact ? exactScore : fuzzyScore;
  let best = NO_MATCH;
  for (const field of fieldsOf(term)) {
    const s = score(term.value, text[field]) * FIELD_WEIGHTS[field];
    if (s > best) best = s;
  }
  return best;
};

/** The field and positions behind termScore's result, for highlighting. */
const termHighlight = (term, text) => {
  const match = term.exact ? exactMatch : fuzzyMatch;
  let best = null;
  for (const field of fieldsOf(term)) {
    const m = match(term.value, text[field]);
    if (m && (!best || m.score * FIELD_WEIGHTS[field] > best.score)) {
      best = { field, score: m.score * FIELD_WEIGHTS[field], positions: m.positions };
    }
  }
  return best;
};

const isExcludedBy = (term, text) => fieldsOf(term).some((field) => text[field].includes(term.value));

/** Turn a parsed query into a function scoring a prepared record, or returning NO_MATCH. */
const compileQuery = ({ terms, flags }) => {
  const flagEntries = Object.entries(flags);
  const positive = terms.filter((term) => !term.negate);
  const negative = terms.filter((term) => term.negate);
  const mightMatch = (term, all) => (term.exact ? all.includes(term.value) : isSubsequence(term.value, all));

  return (entry) => {
    const { record, text } = entry;
    for (let i = 0; i < flagEntries.length; i++) {
      if (record[flagEntries[i][0]] !== flagEntries[i][1]) return NO_MATCH;
    }
    for (let i = 0; i < positive.length; i++) if (!mightMatch(positive[i], text.all)) return NO_MATCH;
    for (let i = 0; i < negative.length; i++) if (isExcludedBy(negative[i], text)) return NO_MATCH;
    let total = 0;
    for (let i = 0; i < positive.length; i++) {
      const s = termScore(positive[i], text);
      if (s === NO_MATCH) return NO_MATCH;
      total += s;
    }
    return total;
  };
};

const highlightsOf = (text, terms) =>
  terms
    .filter((term) => !term.negate)
    .map((term) => termHighlight(term, text))
    .reduce(
      (highlights, { field, positions }) => ({
        ...highlights,
        [field]: [...new Set([...(highlights[field] ?? []), ...positions])].sort((a, b) => a - b),
      }),
      {},
    );

const byScoreThenDate = (a, b) => b.score - a.score || b.entry.record.date - a.entry.record.date;

/**
 * Search prepared records.
 * @returns {{total: number, results: {record, score, highlights}[], matched: object[]}}
 *   `matched` holds every matching prepared entry, for incremental narrowing.
 */
export const search = (prepared, query, { now = Date.now(), limit = 50 } = {}) => {
  const scoreOf = compileQuery(query);
  const top = createTopK(limit, byScoreThenDate);
  const matched = [];
  for (const entry of prepared) {
    const score = scoreOf(entry);
    if (score !== NO_MATCH) {
      matched.push(entry);
      top.offer({ entry, score: score + recencyBonus(entry.record.date, now) });
    }
  }
  return {
    total: matched.length,
    matched,
    results: top.items().map(({ entry, score }) => ({
      record: entry.record,
      score,
      highlights: highlightsOf(entry.text, query.terms),
    })),
  };
};
