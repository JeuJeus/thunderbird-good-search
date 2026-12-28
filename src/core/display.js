// SPDX-License-Identifier: AGPL-3.0-or-later

/** Split `text` into runs of highlighted and plain characters. */
export const segments = (text, positions = []) => {
  const marked = new Set(positions);
  const runs = [];
  for (let i = 0; i < text.length; i++) {
    const match = marked.has(i);
    const last = runs.at(-1);
    if (last && last.match === match) last.text += text[i];
    else runs.push({ text: text[i], match });
  }
  return runs;
};

const NAME_AND_ADDRESS = /^\s*(.*?)\s*<[^>]*>\s*$/;

/**
 * The part of an author to show: the display name, unless a highlight falls
 * outside of it. Positions are shifted to the returned text.
 */
export const displayAuthor = (author, positions = []) => {
  const full = { text: author, positions };
  const rawName = author.match(NAME_AND_ADDRESS)?.[1];
  if (!rawName) return full;
  const quoted = rawName.length > 1 && rawName.startsWith('"') && rawName.endsWith('"');
  const name = quoted ? rawName.slice(1, -1) : rawName;
  const start = author.indexOf(rawName) + (quoted ? 1 : 0);
  const end = start + name.length;
  if (!name || positions.some((p) => p < start || p >= end)) return full;
  return { text: name, positions: positions.map((p) => p - start) };
};

const DAY_MS = 86_400_000;

/** Compact date for a result row: time today, weekday this week, else day and month (and year). */
export const formatDate = (date, now, { locale, timeZone } = {}) => {
  if (!date) return "";
  const format = (options) => new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(date);
  const sameIn = (options) => format(options) === new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(now);

  if (sameIn({ year: "numeric", month: "numeric", day: "numeric" })) {
    return format({ hour: "2-digit", minute: "2-digit" });
  }
  if (date <= now && now - date < 6 * DAY_MS) return format({ weekday: "short" });
  if (sameIn({ year: "numeric" })) return format({ day: "numeric", month: "short" });
  return format({ day: "numeric", month: "short", year: "numeric" });
};
