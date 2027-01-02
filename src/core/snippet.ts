// SPDX-License-Identifier: AGPL-3.0-or-later

import { fold, foldOrigins, unfoldPositions, isWordChar } from "./normalize.ts";
import { bodyWords, wildcardTester, WORD, type QueryWord, type WildWord } from "./body-index.ts";
import type { Highlighted } from "./display.ts";

/** A snippet of a message's text; `file` names the attachment it is from, if it is from one. */
export interface Snippet extends Highlighted {
  readonly file?: string;
}

const CONTEXT_BEFORE = 40;
const ELLIPSIS = "…";

/** The positions `at`, `at + 1`, … of `length` UTF-16 code units. */
const range = (at: number, length: number): readonly number[] => Array.from({ length }, (_, offset) => at + offset);

const startsWord = (text: string, i: number): boolean => i === 0 || !isWordChar(text.charAt(i - 1));

/** Every start of `word` at the beginning of a word of `text` (both normalized). */
const wordStarts = function* (text: string, word: string): Generator<number, void, undefined> {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (startsWord(text, i)) yield i;
};

/** Where a wildcard word's segments sit in a token it matches, relative to the token. */
const segmentPositions = ({ segments, anchored }: WildWord, token: string): readonly number[] =>
  segments.reduce<{ readonly positions: readonly number[]; readonly from: number }>(
    ({ positions, from }, segment, k) => {
      const at = k === 0 && anchored ? 0 : token.indexOf(segment, from);
      return {
        positions: [...positions, ...range(at, segment.length)],
        from: at + segment.length,
      };
    },
    { positions: [], from: 0 },
  ).positions;

/** Every match of a query word (see bodyWords) in normalized `text`: the positions to mark, in text order. */
const matchesOf = function* (text: string, word: QueryWord): Generator<readonly number[], void, undefined> {
  if ("word" in word) {
    for (const at of wordStarts(text, word.word)) yield range(at, word.word.length);
    return;
  }
  const test = wildcardTester(word);
  for (const { 0: token, index } of text.matchAll(WORD)) {
    if (test(token)) yield segmentPositions(word, token).map((offset) => index + offset);
  }
};

/** Where the earliest match of any of `words` starts in `norm`, or -1. */
const firstMatchAt = (norm: string, words: readonly QueryWord[]): number =>
  words
    .map((word) => matchesOf(norm, word).next().value?.[0] ?? -1)
    .filter((at) => at >= 0)
    .reduce((first, at) => (first < 0 || at < first ? at : first), -1);

/** Where a snippet showing the match at `first` begins: some words before it, at a word start. */
const windowStart = (norm: string, first: number): number => {
  const start = Math.max(0, first - CONTEXT_BEFORE);
  if (start === 0) return 0;
  const space = norm.indexOf(" ", start);
  return space >= 0 && space < first ? space + 1 : start;
};

/** The matches of `word` that begin before `end`; the text after it is not scanned. */
const matchesBefore = function* (
  norm: string,
  word: QueryWord,
  end: number,
): Generator<readonly number[], void, undefined> {
  for (const match of matchesOf(norm, word)) {
    if ((match[0] ?? end) >= end) return;
    yield match;
  }
};

/** The positions from `start` to `end` that a match of one of `words` covers, in order. */
const markedIn = (norm: string, words: readonly QueryWord[], start: number, end: number): readonly number[] => {
  const marked = new Set(
    words
      .flatMap((word) => [...matchesBefore(norm, word, end)])
      .flat()
      .filter((i) => i >= start && i < end),
  );
  return [...marked].sort((a, b) => a - b);
};

/** The distinct query words of `values`. */
const wordsOf = (values: readonly string[]): readonly QueryWord[] => [
  ...new Map(values.flatMap(bodyWords).map((word) => [JSON.stringify(word), word])).values(),
];

/** Every position of `text` that a match of one of `values` covers, like snippet() marks them: for a whole text. */
export const highlightAll = (text: string, values: readonly string[], norm: string = fold(text)): readonly number[] =>
  unfoldPositions(markedIn(norm, wordsOf(values), 0, norm.length), foldOrigins(text));

/** Where position `at` of fold(text) is in `text` (`origins` from foldOrigins(text)); `length` past its end. */
const originOf = (at: number, origins: readonly number[] | null, length: number): number =>
  origins ? (origins[at] ?? length) : at;

/**
 * A piece of `text` around the first place where one of `values` (normalized
 * query terms) matches, with every match in it highlighted, like the body index
 * matches them: each word as a word prefix, words with `*` by pattern within a word.
 * `norm` is fold(text), for callers that keep it. Matches are found in `norm`;
 * where a ß makes it longer than `text`, positions are mapped back to `text`.
 */
export const snippet = (
  text: string,
  values: readonly string[],
  width = 160,
  norm: string = fold(text),
): Highlighted | null => {
  if (!text) return null;
  const words = wordsOf(values);
  const first = firstMatchAt(norm, words);
  if (first < 0) return null;

  const start = windowStart(norm, first);
  const end = Math.min(norm.length, start + width);
  const origins = foldOrigins(text);
  const from = originOf(start, origins, text.length);
  const to = end < norm.length ? originOf(end, origins, text.length) : text.length;
  const prefix = from > 0 ? ELLIPSIS : "";
  return {
    text: prefix + text.slice(from, to) + (to < text.length ? ELLIPSIS : ""),
    positions: unfoldPositions(markedIn(norm, words, start, end), origins).map((i) => i - from + prefix.length),
  };
};
