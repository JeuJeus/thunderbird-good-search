// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Quoted phrases in message text. The body index stores words, not their
// order, so it finds every text that has all the words of a phrase anywhere.
// These check, against the stored text, that they stand next to each other, in
// order: the results shown are checked so (background/endpoint.ts).

import { bodyWords, wildcardTester, type QueryWord } from "./body-index.ts";

/** The pieces a normalized query value splits into, as bodyWords splits it. */
const piecesOf = (value: string): readonly string[] => value.split(/[^\p{L}\p{N}*]+/u).filter(Boolean);

/**
 * Whether a normalized query value is a phrase whose word order can be
 * checked: two words or more, none left out by the body index (like a lone `*`).
 */
export const isCheckablePhrase = (value: string): boolean => {
  const words = bodyWords(value);
  return words.length >= 2 && words.length === piecesOf(value).length;
};

/** A test of a text word against a query word: whole, or as a prefix, as the body index matches it. */
const testOf = (word: QueryWord, whole: boolean): ((token: string) => boolean) => {
  if (!("word" in word)) return wildcardTester(word, whole);
  const { word: literal } = word;
  return whole ? (token) => token === literal : (token) => token.startsWith(literal);
};

/**
 * Whether the words of phrase `value` stand next to each other, in order, in
 * `norm` (a normalized text): all but the last whole, the last as a prefix, so
 * a phrase still matches while its last word is being typed. Anything that is
 * not a letter or digit separates words ("radon, regard" has the phrase
 * "radon regard"). True for a value that is no checkable phrase.
 */
export const hasPhrase = (norm: string, value: string): boolean => {
  if (!isCheckablePhrase(value)) return true;
  const words = bodyWords(value);
  const tests = words.map((word, i) => testOf(word, i < words.length - 1));
  const [first] = words;
  // A plain first word: only where it starts a word can the phrase start. Else every word.
  const literal = first && "word" in first ? first.word : "";
  for (let at = norm.indexOf(literal); at >= 0; at = norm.indexOf(literal, at + 1)) {
    if (at > 0 && WORD_CHAR.test(norm.charAt(at - 1))) continue;
    if (wordsFrom(norm, at, tests)) return true;
  }
  return false;
};

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** The next word from `lastIndex`, after what separates it. */
const NEXT_WORD = /[^\p{L}\p{N}]*([\p{L}\p{N}]+)/uy;

/** Whether the words of `norm` from `at` on pass `tests`, one each, in order. */
const wordsFrom = (norm: string, at: number, tests: readonly ((token: string) => boolean)[]): boolean => {
  NEXT_WORD.lastIndex = at;
  for (const test of tests) {
    const token = NEXT_WORD.exec(norm)?.[1];
    if (token === undefined || !test(token)) return false;
  }
  return true;
};
