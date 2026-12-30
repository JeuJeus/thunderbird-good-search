// SPDX-License-Identifier: AGPL-3.0-or-later

import { memoize } from "./memo.ts";

const WORD_CHAR = /[\p{L}\p{N}]/u;
const COMBINING_MARKS = /\p{M}/gu;
const ASCII = /^\p{ASCII}*$/u;

/** `candidate` if it is still one UTF-16 code unit (so positions stay put), else `fallback`. */
const oneUnitOr = (candidate: string, fallback: string): string => (candidate.length === 1 ? candidate : fallback);

/** A code unit without its accents and in lower case, or as it is if that would change its length. */
const foldUnit = memoize((unit: string): string => {
  const stripped = unit.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
  return oneUnitOr(stripped, oneUnitOr(unit.toLowerCase(), unit));
});

const ASCII_LIMIT = 0x80;
const codeOf = (char: string): number => char.charCodeAt(0);
const [DIGIT_FIRST, DIGIT_LAST] = [codeOf("0"), codeOf("9")];
const [LOWER_FIRST, LOWER_LAST] = [codeOf("a"), codeOf("z")];
const [UPPER_FIRST, UPPER_LAST] = [codeOf("A"), codeOf("Z")];

/** Whether `char` is part of a word (a letter or digit). ASCII is checked without a regex: matching calls this per character. */
export const isWordChar = (char: string): boolean => {
  const code = codeOf(char);
  if (code >= ASCII_LIMIT) return WORD_CHAR.test(char);
  return (
    (code >= DIGIT_FIRST && code <= DIGIT_LAST) ||
    (code >= LOWER_FIRST && code <= LOWER_LAST) ||
    (code >= UPPER_FIRST && code <= UPPER_LAST)
  );
};

/**
 * Case- and diacritic-insensitive form of `text` for matching.
 * Index-preserving: result[i] is the folded form of text[i] (UTF-16 code units),
 * so match positions can be used to highlight the original string.
 */
export const normalize = (text: string | null | undefined): string => {
  if (!text) return "";
  if (ASCII.test(text)) return text.toLowerCase();
  // Per UTF-16 code unit, not per code point, so positions stay put. Runs over
  // every header field of every message: a plain loop (see eslint.config.ts).
  let out = "";
  for (let i = 0; i < text.length; i++) out += foldUnit(text.charAt(i));
  return out;
};

// ß (and ẞ, which normalize() lowercases to it) is spelled "ss" when it is not
// at hand, so "grusse" should find "Grüße". That makes the text longer, which
// normalize() must not: fold() does it on top, for matching, and foldOrigins()
// maps positions in the folded text back to the original for highlighting.
const SHARP_S = "ß";
const SHARP_S_SPELLED = "ss";
const HAS_SHARP_S = /[ßẞ]/u;

/** A normalized string (see normalize()) with ß spelled out as "ss". */
export const foldSharpS = (norm: string): string =>
  norm.includes(SHARP_S) ? norm.replaceAll(SHARP_S, SHARP_S_SPELLED) : norm;

/** The form of `text` that matching compares: normalize(), with ß spelled out as "ss". */
export const fold = (text: string | null | undefined): string => foldSharpS(normalize(text));

/**
 * For each code unit of fold(text), the position in `text` it comes from; null
 * when fold(text) is as long as `text`, so positions need no mapping.
 */
export const foldOrigins = (text: string | null | undefined): readonly number[] | null => {
  if (!text || !HAS_SHARP_S.test(text)) return null;
  const norm = normalize(text);
  return Array.from({ length: norm.length }, (_, i) => (norm.charAt(i) === SHARP_S ? [i, i] : [i])).flat();
};

/** Positions in fold(text) mapped back to `text`, with `origins` from foldOrigins(text). */
export const unfoldPositions = (positions: readonly number[], origins: readonly number[] | null): readonly number[] =>
  origins ? [...new Set(positions.map((at) => origins[at] ?? at))] : positions;
