// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Fuzzy subsequence matcher in the spirit of fzf's v1 algorithm.
// Both arguments are expected to be normalized already (see normalize.js).
// The *Score variants allocate nothing and return NO_MATCH when there is no
// match; they are the hot path. The *Match variants also report positions.

export const NO_MATCH = -Infinity;

const SCORE_MATCH = 16;
const PENALTY_GAP_START = 3;
const PENALTY_GAP_EXTENSION = 1;
const BONUS_START = 10;
const BONUS_BOUNDARY = 8;
const BONUS_CONSECUTIVE = 5;
const FIRST_CHAR_MULTIPLIER = 2;

const WORD_CHAR = /[\p{L}\p{N}]/u;

const isWordChar = (c) => {
  const code = c.charCodeAt(0);
  if (code < 128) {
    return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
  }
  return WORD_CHAR.test(c);
};

const positionBonus = (text, i) => {
  if (i === 0) return BONUS_START;
  return isWordChar(text[i - 1]) ? 0 : BONUS_BOUNDARY;
};

const charScore = (text, pos, prev) => {
  if (prev < 0) return SCORE_MATCH + positionBonus(text, pos) * FIRST_CHAR_MULTIPLIER;
  const gap = pos - prev - 1;
  const step = gap === 0 ? BONUS_CONSECUTIVE : -(PENALTY_GAP_START + (gap - 1) * PENALTY_GAP_EXTENSION);
  return SCORE_MATCH + positionBonus(text, pos) + step;
};

/** Score the greedy forward match of `pattern` from `start`; collect positions into `out` if given. */
const scoreFrom = (pattern, text, start, out) => {
  let score = 0;
  let prev = -1;
  for (let k = 0, i = start - 1; k < pattern.length; k++) {
    i = text.indexOf(pattern[k], i + 1);
    score += charScore(text, i, prev);
    if (out) out.push(i);
    prev = i;
  }
  return score;
};

/** fzf v1: forward scan to the first complete match, backward scan to tighten it. Start index or -1. */
const tightestStart = (pattern, text) => {
  let i = -1;
  for (let k = 0; k < pattern.length; k++) {
    i = text.indexOf(pattern[k], i + 1);
    if (i < 0) return -1;
  }
  for (let k = pattern.length - 2; k >= 0; k--) i = text.lastIndexOf(pattern[k], i - 1);
  return i;
};

/** Start of the first substring occurrence on a word boundary; with `fallback`, else of the first one; or -1. */
const substringStart = (pattern, text, fallback) => {
  const first = text.indexOf(pattern);
  for (let i = first; i >= 0; i = text.indexOf(pattern, i + 1)) {
    if (i === 0 || !isWordChar(text[i - 1])) return i;
  }
  return fallback ? first : -1;
};

/** Start index of the best-scoring fuzzy candidate and its score. */
const bestFuzzy = (pattern, text) => {
  const start = tightestStart(pattern, text);
  if (start < 0) return [-1, NO_MATCH];
  const score = scoreFrom(pattern, text, start);
  const sub = substringStart(pattern, text, false);
  if (sub >= 0) {
    const subScore = scoreFrom(pattern, text, sub);
    if (subScore > score) return [sub, subScore];
  }
  return [start, score];
};

const withPositions = (pattern, text, start) => {
  if (start < 0) return null;
  const positions = [];
  const score = scoreFrom(pattern, text, start, positions);
  return { score, positions };
};

/** Whether `pattern` is a subsequence of `text`: the cheapest possible check. */
export const isSubsequence = (pattern, text) => {
  for (let k = 0, i = -1; k < pattern.length; k++) {
    i = text.indexOf(pattern[k], i + 1);
    if (i < 0) return false;
  }
  return true;
};

/** Score of `pattern` as a subsequence of `text`, or NO_MATCH. */
export const fuzzyScore = (pattern, text) => {
  if (pattern.length === 0) return 0;
  if (pattern.length > text.length) return NO_MATCH;
  return bestFuzzy(pattern, text)[1];
};

/** Score of `pattern` as a substring of `text`, or NO_MATCH. */
export const exactScore = (pattern, text) => {
  if (pattern.length === 0) return 0;
  const start = substringStart(pattern, text, true);
  return start < 0 ? NO_MATCH : scoreFrom(pattern, text, start);
};

/**
 * Match `pattern` as a subsequence of `text`.
 * @returns {{score: number, positions: number[]} | null}
 */
export const fuzzyMatch = (pattern, text) => {
  if (pattern.length === 0) return { score: 0, positions: [] };
  if (pattern.length > text.length) return null;
  return withPositions(pattern, text, bestFuzzy(pattern, text)[0]);
};

/**
 * Match `pattern` as a contiguous substring of `text`.
 * @returns {{score: number, positions: number[]} | null}
 */
export const exactMatch = (pattern, text) => {
  if (pattern.length === 0) return { score: 0, positions: [] };
  return withPositions(pattern, text, substringStart(pattern, text, true));
};
