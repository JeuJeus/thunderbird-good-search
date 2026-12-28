// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Query language:
//   word            fuzzy match in any field
//   "some phrase"   exact (substring) match
//   from: f:        author        to: t:      recipients (to, cc, bcc)
//   subject: s:     subject       in: folder: folder path
//   body: b:        message text only (see body-index.js)
//   -term           exclude matches
//   is:unread is:read is:flagged is:starred

import { normalize } from "./normalize.js";

const FIELD_PREFIXES = {
  from: "author",
  f: "author",
  to: "recipients",
  t: "recipients",
  subject: "subject",
  s: "subject",
  in: "folder",
  folder: "folder",
  body: "body",
  b: "body",
};

const FLAG_VALUES = {
  unread: ["read", false],
  read: ["read", true],
  flagged: ["flagged", true],
  starred: ["flagged", true],
};

const TOKEN = /[^\s"]*"[^"]*"?|\S+/g;
const PREFIXED = /^([a-z]+):(.*)$/is;

const unquote = (raw) => {
  const quoted = raw.startsWith('"');
  return { quoted, text: quoted ? raw.replace(/^"|"$/g, "") : raw };
};

const parseToken = (token) => {
  const negate = token.length > 1 && token.startsWith("-");
  const body = negate ? token.slice(1) : token;
  const [, prefix = "", rest = ""] = body.match(PREFIXED) ?? [];
  const key = prefix.toLowerCase();

  if (key === "is" && FLAG_VALUES[rest.toLowerCase()]) {
    const [flag, value] = FLAG_VALUES[rest.toLowerCase()];
    return { kind: "flag", flag, value: negate ? !value : value };
  }

  const field = FIELD_PREFIXES[key];
  const { quoted, text } = unquote(field ? rest : body);
  if (!text) return null;
  return { kind: "term", field: field ?? "any", value: normalize(text), raw: text, exact: quoted, negate };
};

/** Parse a raw query string into match terms and flag filters. */
export const parseQuery = (input) =>
  (input.match(TOKEN) ?? [])
    .map(parseToken)
    .filter(Boolean)
    .reduce(
      (query, { kind, ...item }) =>
        kind === "flag"
          ? { ...query, flags: { ...query.flags, [item.flag]: item.value } }
          : { ...query, terms: [...query.terms, item] },
      { terms: [], flags: {} },
    );

const isSubsequenceOf = (needle, haystack) => {
  let i = 0;
  for (const c of haystack) if (c === needle[i]) i++;
  return i === needle.length;
};

/** Every record matching `term` also matches `previous`. */
const implies = (term, previous) =>
  term.field === previous.field &&
  (previous.exact
    ? term.exact && term.value.includes(previous.value)
    : isSubsequenceOf(previous.value, term.value));

const sameTerm = (a, b) => a.field === b.field && a.value === b.value && a.exact === b.exact;

/**
 * Whether `next` matches a subset of what `previous` matched, so searching
 * only the previous matches gives the full answer (incremental narrowing).
 */
export const refines = (next, previous) => {
  const positive = next.terms.filter((t) => !t.negate);
  const negative = next.terms.filter((t) => t.negate);
  return (
    Object.entries(previous.flags).every(([flag, value]) => next.flags[flag] === value) &&
    previous.terms.every((old) =>
      old.negate ? negative.some((t) => sameTerm(t, old)) : positive.some((t) => implies(t, old)),
    )
  );
};
