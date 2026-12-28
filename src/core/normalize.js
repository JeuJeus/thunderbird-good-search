// SPDX-License-Identifier: AGPL-3.0-or-later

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
