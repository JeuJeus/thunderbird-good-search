// SPDX-License-Identifier: AGPL-3.0-or-later

import { normalize } from "./normalize.js";
import { queryWords } from "./body-index.js";

const WORD_CHAR = /[\p{L}\p{N}]/u;
const CONTEXT_BEFORE = 40;

const startsWord = (text, i) => i === 0 || !WORD_CHAR.test(text[i - 1]);

/** Every start of `word` at the beginning of a word of `text` (both normalized). */
const wordStarts = function* (text, word) {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (startsWord(text, i)) yield i;
};

/**
 * A piece of `text` around the first place where one of `values` (normalized
 * query terms) matches, with every match in it highlighted, like the body index
 * matches them: each word as a word prefix.
 * @returns {{text: string, positions: number[]} | null}
 */
export const snippet = (text, values, width = 160) => {
  if (!text) return null;
  const norm = normalize(text);
  const words = [...new Set(values.flatMap(queryWords))];
  let first = -1;
  for (const word of words) {
    const { value: at = -1 } = wordStarts(norm, word).next();
    if (at >= 0 && (first < 0 || at < first)) first = at;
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
    for (const at of wordStarts(norm, word)) {
      if (at >= end) break;
      for (let i = Math.max(at, start); i < Math.min(at + word.length, end); i++) marked.add(i);
    }
  }
  const prefix = start > 0 ? "…" : "";
  return {
    text: prefix + text.slice(start, end) + (end < text.length ? "…" : ""),
    positions: [...marked].sort((a, b) => a - b).map((i) => i - start + prefix.length),
  };
};
