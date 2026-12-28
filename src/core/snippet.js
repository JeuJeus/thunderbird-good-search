// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalize, isWordChar } from "./normalize.js";
import { bodyWords, wildcardTester } from "./body-index.js";

const CONTEXT_BEFORE = 40;

const startsWord = (text, i) => i === 0 || !isWordChar(text[i - 1]);

/** Every start of `word` at the beginning of a word of `text` (both normalized). */
const wordStarts = function* (text, word) {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (startsWord(text, i)) yield i;
};

const TOKEN = /[\p{L}\p{N}]+/gu;

/** Where a wildcard word's segments sit in a token it matches, relative to the token. */
const segmentPositions = ({ segments, anchored }, token) => {
  const positions = [];
  let from = 0;
  for (let k = 0; k < segments.length; k++) {
    const at = k === 0 && anchored ? 0 : token.indexOf(segments[k], from);
    for (let c = 0; c < segments[k].length; c++) positions.push(at + c);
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
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (test(token)) yield segmentPositions(word, token).map((p) => index + p);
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
  let first = -1;
  for (const word of words) {
    const { value: match } = matchesOf(norm, word).next();
    if (match && (first < 0 || match[0] < first)) first = match[0];
  }
  if (first < 0) return null;

  let start = Math.max(0, first - CONTEXT_BEFORE);
  if (start > 0) {
    const space = norm.indexOf(" ", start);
    if (space >= 0 && space < first) start = space + 1;
  }
  const end = Math.min(text.length, start + width);
  const marked = new Set();
  for (const word of words) {
    for (const match of matchesOf(norm, word)) {
      if (match[0] >= end) break;
      for (const i of match) if (i >= start && i < end) marked.add(i);
    }
  }
  const prefix = start > 0 ? "…" : "";
  return {
    text: prefix + text.slice(start, end) + (end < text.length ? "…" : ""),
    positions: [...marked].sort((a, b) => a - b).map((i) => i - start + prefix.length),
  };
};
