// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalize, isWordChar } from "./normalize.js";
import { bodyWords, wildcardTester, WORD } from "./body-index.js";

const CONTEXT_BEFORE = 40;

const startsWord = (text, i) => i === 0 || !isWordChar(text[i - 1]);

/** Every start of `word` at the beginning of a word of `text` (both normalized). */
const wordStarts = function* (text, word) {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (startsWord(text, i)) yield i;
};

/** Where a wildcard word's segments sit in a token it matches, relative to the token. */
const segmentPositions = ({ segments, anchored }, token) => {
  const positions = [];
  let from = 0;
  for (let k = 0; k < segments.length; k++) {
    const at = k === 0 && anchored ? 0 : token.indexOf(segments[k], from);
    for (let offset = 0; offset < segments[k].length; offset++) positions.push(at + offset);
    from = at + segments[k].length;
  }
  return positions;
};

/** Every match of a query word (see bodyWords) in normalized `text`: the positions to mark, in text order. */
const matchesOf = function* (text, word) {
  if (word.word !== undefined) {
    for (const at of wordStarts(text, word.word)) yield Array.from(word.word, (_, i) => at + i);
    return;
  }
  const test = wildcardTester(word);
  for (const { 0: token, index } of text.matchAll(WORD)) {
    if (test(token)) yield segmentPositions(word, token).map((offset) => index + offset);
  }
};

/**
 * A piece of `text` around the first place where one of `values` (normalized
 * query terms) matches, with every match in it highlighted, like the body index
 * matches them: each word as a word prefix, words with `*` by pattern within a word.
 * `norm` is normalize(text), for callers that keep it.
 * @returns {{text: string, positions: number[]} | null}
 */
export const snippet = (text, values, width = 160, norm = normalize(text)) => {
  if (!text) return null;
  const unique = new Map(values.flatMap(bodyWords).map((word) => [JSON.stringify(word), word]));
  const words = [...unique.values()];
  const first = firstMatchAt(norm, words);
  if (first < 0) return null;

  const start = windowStart(norm, first);
  const end = Math.min(text.length, start + width);
  const prefix = start > 0 ? "…" : "";
  return {
    text: prefix + text.slice(start, end) + (end < text.length ? "…" : ""),
    positions: markedIn(norm, words, start, end).map((i) => i - start + prefix.length),
  };
};

/** Where the earliest match of any of `words` starts in `norm`, or -1. */
const firstMatchAt = (norm, words) =>
  words
    .map((word) => matchesOf(norm, word).next().value?.[0] ?? -1)
    .filter((at) => at >= 0)
    .reduce((first, at) => (first < 0 || at < first ? at : first), -1);

/** Where a snippet showing the match at `first` begins: some words before it, at a word start. */
const windowStart = (norm, first) => {
  const start = Math.max(0, first - CONTEXT_BEFORE);
  if (start === 0) return 0;
  const space = norm.indexOf(" ", start);
  return space >= 0 && space < first ? space + 1 : start;
};

/** The positions from `start` to `end` that a match of one of `words` covers, in order. */
const markedIn = (norm, words, start, end) => {
  const marked = new Set();
  for (const word of words) {
    for (const match of matchesOf(norm, word)) {
      if (match[0] >= end) break;
      match.filter((i) => i >= start && i < end).forEach((i) => marked.add(i));
    }
  }
  return [...marked].sort((a, b) => a - b);
};
