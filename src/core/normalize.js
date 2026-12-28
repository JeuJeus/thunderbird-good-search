// SPDX-License-Identifier: AGPL-3.0-or-later

const WORD_CHAR = /[\p{L}\p{N}]/u;
const COMBINING_MARKS = /\p{M}/gu;
const ASCII = /^[\x00-\x7f]*$/;
const cache = new Map();

const foldUnit = (unit) => {
  let folded = cache.get(unit);
  if (folded === undefined) {
    const stripped = unit.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
    const lower = unit.toLowerCase();
    folded = stripped.length === 1 ? stripped : lower.length === 1 ? lower : unit;
    cache.set(unit, folded);
  }
  return folded;
};

/** Whether the character `c` is part of a word (a letter or digit). ASCII is checked without a regex. */
export const isWordChar = (c) => {
  const code = c.charCodeAt(0);
  if (code < 128) {
    return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
  }
  return WORD_CHAR.test(c);
};

/**
 * Case- and diacritic-insensitive form of `text` for matching.
 * Index-preserving: result[i] is the folded form of text[i] (UTF-16 code units),
 * so match positions can be used to highlight the original string.
 */
export const normalize = (text) => {
  if (!text) return "";
  if (ASCII.test(text)) return text.toLowerCase();
  let out = "";
  for (let i = 0; i < text.length; i++) out += foldUnit(text[i]);
  return out;
};
