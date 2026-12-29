// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Fuzzy subsequence matcher in the spirit of fzf's v1 algorithm.
// Both arguments are expected to be normalized already (see normalize.ts).
// The *Score variants allocate nothing and return NO_MATCH when there is no
// match; they are the hot path, run per record and keystroke, and use plain
// loops (see eslint.config.ts). The *Match variants also report positions.

import { isWordChar } from "./normalize.ts";

export const NO_MATCH = -Infinity;

/** A match: its score, and the positions in the text it covers, ascending. */
export interface Match {
  readonly score: number;
  readonly positions: readonly number[];
}

const SCORE_MATCH = 16;
const PENALTY_GAP_START = 3;
const PENALTY_GAP_EXTENSION = 1;
const BONUS_START = 10;
const BONUS_BOUNDARY = 8;
const BONUS_CONSECUTIVE = 5;
const FIRST_CHAR_MULTIPLIER = 2;

const positionBonus = (text: string, i: number): number => {
  if (i === 0) return BONUS_START;
  return isWordChar(text.charAt(i - 1)) ? 0 : BONUS_BOUNDARY;
};

const charScore = (text: string, pos: number, prev: number): number => {
  if (prev < 0) return SCORE_MATCH + positionBonus(text, pos) * FIRST_CHAR_MULTIPLIER;
  const gap = pos - prev - 1;
  const step = gap === 0 ? BONUS_CONSECUTIVE : -(PENALTY_GAP_START + (gap - 1) * PENALTY_GAP_EXTENSION);
  return SCORE_MATCH + positionBonus(text, pos) + step;
};

/**
 * The highest score any match of `pattern` can get, by charScore: the first
 * character at the start of the text, each other one right after the one
 * before, on a word boundary where that one is no word character. A gap never
 * scores more (its penalty is at least the boundary bonus it might win).
 * Holds for fuzzy, exact and wildcard matches (pass the segments joined).
 */
export const maxScore = (pattern: string): number => {
  let score = 0;
  for (let k = 0; k < pattern.length; k++) {
    score +=
      k === 0
        ? SCORE_MATCH + BONUS_START * FIRST_CHAR_MULTIPLIER
        : SCORE_MATCH + BONUS_CONSECUTIVE + (isWordChar(pattern.charAt(k - 1)) ? 0 : BONUS_BOUNDARY);
  }
  return score;
};

/** Where the greedy forward match of `pattern` from `start` puts each of its characters. */
const positionsFrom = (pattern: string, text: string, start: number): number[] => {
  const positions: number[] = [];
  for (let k = 0, i = start - 1; k < pattern.length; k++) {
    i = text.indexOf(pattern.charAt(k), i + 1);
    positions.push(i);
  }
  return positions;
};

/** Score the greedy forward match of `pattern` from `start`, allocating nothing. */
const scoreFrom = (pattern: string, text: string, start: number): number => {
  let score = 0;
  for (let k = 0, i = start - 1, prev = -1; k < pattern.length; k++, prev = i) {
    i = text.indexOf(pattern.charAt(k), i + 1);
    score += charScore(text, i, prev);
  }
  return score;
};

/** fzf v1: forward scan to the first complete match, backward scan to tighten it. Start index or -1. */
const tightestStart = (pattern: string, text: string): number => {
  let i = -1;
  for (let k = 0; k < pattern.length; k++) {
    i = text.indexOf(pattern.charAt(k), i + 1);
    if (i < 0) return -1;
  }
  for (let k = pattern.length - 2; k >= 0; k--) i = text.lastIndexOf(pattern.charAt(k), i - 1);
  return i;
};

/** Start of the first substring occurrence on a word boundary; with `fallback`, else of the first one; or -1. */
const substringStart = (pattern: string, text: string, fallback: boolean): number => {
  const first = text.indexOf(pattern);
  for (let i = first; i >= 0; i = text.indexOf(pattern, i + 1)) {
    if (i === 0 || !isWordChar(text.charAt(i - 1))) return i;
  }
  return fallback ? first : -1;
};

/**
 * Start index of the best-scoring fuzzy candidate: the tightest subsequence, or
 * a substring on a word boundary if that scores higher; -1 if there is none.
 * `withScore(start, score)` receives the winner, so the hot path allocates nothing.
 */
const bestFuzzy = <T>(pattern: string, text: string, withScore: (start: number, score: number) => T): T => {
  const start = tightestStart(pattern, text);
  if (start < 0) return withScore(-1, NO_MATCH);
  const score = scoreFrom(pattern, text, start);
  const sub = substringStart(pattern, text, false);
  if (sub >= 0) {
    const subScore = scoreFrom(pattern, text, sub);
    if (subScore > score) return withScore(sub, subScore);
  }
  return withScore(start, score);
};

const scoreOnly = (_start: number, score: number): number => score;
const startOnly = (start: number): number => start;

const withPositions = (pattern: string, text: string, start: number): Match | null =>
  start < 0 ? null : { score: scoreFrom(pattern, text, start), positions: positionsFrom(pattern, text, start) };

/** Whether `pattern` is a subsequence of `text`: the cheapest possible check. */
export const isSubsequence = (pattern: string, text: string): boolean => {
  for (let k = 0, i = -1; k < pattern.length; k++) {
    i = text.indexOf(pattern.charAt(k), i + 1);
    if (i < 0) return false;
  }
  return true;
};

/** Score of `pattern` as a subsequence of `text`, or NO_MATCH. */
export const fuzzyScore = (pattern: string, text: string): number => {
  if (pattern.length === 0) return 0;
  if (pattern.length > text.length) return NO_MATCH;
  return bestFuzzy(pattern, text, scoreOnly);
};

/** Score of `pattern` as a substring of `text`, or NO_MATCH. */
export const exactScore = (pattern: string, text: string): number => {
  if (pattern.length === 0) return 0;
  const start = substringStart(pattern, text, true);
  return start < 0 ? NO_MATCH : scoreFrom(pattern, text, start);
};

/** Match `pattern` as a subsequence of `text`. */
export const fuzzyMatch = (pattern: string, text: string): Match | null => {
  if (pattern.length === 0) return { score: 0, positions: [] };
  if (pattern.length > text.length) return null;
  return withPositions(pattern, text, bestFuzzy(pattern, text, startOnly));
};

/** Match `pattern` as a contiguous substring of `text`. */
export const exactMatch = (pattern: string, text: string): Match | null => {
  if (pattern.length === 0) return { score: 0, positions: [] };
  return withPositions(pattern, text, substringStart(pattern, text, true));
};

/** Score of a match at `positions` (ascending) in `text`, as the matchers above score them. */
const scorePositions = (text: string, positions: readonly number[]): number =>
  positions.reduce((score, position, k) => score + charScore(text, position, positions[k - 1] ?? -1), 0);

/** Positions of `segments` found in order in `text`, the first from `start`; or null. */
const segmentsFrom = (segments: readonly string[], text: string, start: number): number[] | null => {
  const positions: number[] = [];
  let from = start;
  for (const [k, segment] of segments.entries()) {
    const at = k === 0 ? start : text.indexOf(segment, from);
    if (at < 0) return null;
    for (let offset = 0; offset < segment.length; offset++) positions.push(at + offset);
    from = at + segment.length;
  }
  return positions;
};

/**
 * Match a wildcard pattern, given as its literal `segments` ("inv*2025" is
 * ["inv", "2025"]): each segment as a substring, in order, anything between.
 * The first segment prefers a word start, like exact matches.
 */
export const wildcardMatch = (segments: readonly string[], text: string): Match | null => {
  const [first] = segments;
  if (first === undefined) return { score: 0, positions: [] };
  const boundary = substringStart(first, text, false);
  const anywhere = text.indexOf(first);
  const positions =
    (boundary >= 0 ? segmentsFrom(segments, text, boundary) : null) ??
    (anywhere >= 0 ? segmentsFrom(segments, text, anywhere) : null);
  return positions ? { score: scorePositions(text, positions), positions } : null;
};

/** Score of wildcardMatch, or NO_MATCH. */
export const wildcardScore = (segments: readonly string[], text: string): number =>
  wildcardMatch(segments, text)?.score ?? NO_MATCH;
