// SPDX-License-Identifier: AGPL-3.0-or-later
// Rough search benchmark on synthetic mail: node scripts/bench.ts [count]
import { prepare, search } from "../src/core/search.ts";
import { parseQuery } from "../src/core/query.ts";
import { createSearchSession } from "../src/core/session.ts";
import { createBodyIndex, type IndexEntry } from "../src/core/body-index.ts";
import { cell } from "../src/core/cell.ts";
import type { SearchOptions } from "../src/core/search.ts";

const DEFAULT_MESSAGES = 100_000;
const count = Number(process.argv[2] ?? DEFAULT_MESSAGES);

/** Each query is timed this many times (after one warm-up run), and the mean shown. */
const RUNS = 5;
/**
 * Synthetic mail: subjects end in "#<number below this>", dates go back up to
 * this many seconds (~1 year). Seconds, as rand() only reaches 2^31 (25 days in ms).
 */
const SUBJECT_NUMBERS = 10_000;
const MAX_AGE_S = 3e7;
const MS_PER_S = 1000;
/** One message in this many is unread, and one in this many flagged. */
const READ_ODDS = 3;
const FLAGGED_ODDS = 20;

/** Message text: words per message, vocabulary size, messages per addAll() batch. */
const WORDS_PER_TEXT = 200;
const VOCABULARY_SIZE = 200_000;
const BATCH_SIZE = 1000;
/** Every this many messages, a text gets the words "radon" and "regard", to find as a phrase. */
const PHRASE_EVERY = 1000;
/** How steeply word frequency falls off: higher means a few words are used much more. */
const ZIPF_EXPONENT = 3;
/** Vocabulary word i is spelled from syllables by the digits of i + this offset, so none is empty. */
const SPELLING_OFFSET = 7;
const BYTES_PER_MB = 1_048_576;

/** Column widths of the printed table. */
const QUERY_COLUMN = 22;
const TYPED_COLUMN = 20;
const TEXT_QUERY_COLUMN = 18;
const TEXT_TYPED_COLUMN = 16;
const TIME_COLUMN = 7;
const TEXT_TIME_COLUMN = 6;

const words =
  "invoice meeting project report update weekly review budget offer contract team lunch release notes travel booking order shipped password reset newsletter".split(
    " ",
  );
const names = "Anna Müller,Bob Smith,Carla Díaz,David Lee,Eva Novak,Frank Ocean,Greta Berg,Hiro Tanaka".split(",");

// A Lehmer random number generator, seeded: every run benchmarks the same mail.
const LEHMER_MULTIPLIER = 16807;
const LEHMER_MODULUS = 2147483647;
const seed = cell(1);
const rand = (below: number): number => {
  seed.update((current) => (current * LEHMER_MULTIPLIER) % LEHMER_MODULUS);
  return seed.get() % below;
};
const pick = (list: readonly string[]): string => list[rand(list.length)] ?? "";

const msSince = (start: number): number => performance.now() - start;
const fixed = (ms: number, width = 0, digits = 1): string => ms.toFixed(digits).padStart(width);

const preparedAt = performance.now();
const records = Array.from({ length: count }, (_, id) =>
  prepare({
    id,
    headerMessageId: `m${id}`,
    subject: `Re: ${pick(words)} ${pick(words)} ${pick(words)} #${rand(SUBJECT_NUMBERS)}`,
    author: `${pick(names)} <${pick(words)}@example.com>`,
    recipients: `${pick(names)} <me@example.com>, ${pick(names)} <team@example.com>`,
    folder: pick(["INBOX", "INBOX/Work", "Archive/2024", "Sent", "Lists/dev"]),
    date: Date.now() - rand(MAX_AGE_S) * MS_PER_S,
    read: rand(READ_ODDS) > 0,
    flagged: rand(FLAGGED_ODDS) === 0,
    tags: [],
    headersOnly: false,
  }),
);
console.log(`prepared ${count} records in ${fixed(msSince(preparedAt), 0, 0)} ms`);

/** The mean time of RUNS searches for `input` after a warm-up, and the hits. */
const timeSearch = (input: string, options?: SearchOptions): { readonly ms: number; readonly total: number } => {
  const query = parseQuery(input);
  search(records, query, options);
  const start = performance.now();
  const totals = Array.from({ length: RUNS }, () => search(records, query, options).total);
  return { ms: msSince(start) / RUNS, total: totals.at(-1) ?? 0 };
};

/** The time each keystroke of typing `typed` takes, narrowing as the popup does. */
const keystrokeTimes = (typed: string, options?: SearchOptions): string => {
  const session = createSearchSession();
  const index = { version: 1, entries: records };
  return Array.from({ length: typed.length }, (_, i) => {
    const start = performance.now();
    session.search(index, typed.slice(0, i + 1), options);
    return fixed(msSince(start), 0, 0);
  }).join(" ");
};

const HEADER_QUERIES = [
  "",
  "i",
  "inv",
  "invoice",
  "inv mar",
  "from:anna budget",
  "pr rep",
  "is:unread offer",
  '"weekly review"',
  "zzz",
];
for (const input of HEADER_QUERIES) {
  const { ms, total } = timeSearch(input);
  console.log(`${JSON.stringify(input).padEnd(QUERY_COLUMN)} ${fixed(ms, TIME_COLUMN)} ms  ${total} hits`);
}
for (const typed of ["invoice march", "from:anna budget", "pr rep"]) {
  console.log(`typing ${JSON.stringify(typed).padEnd(TYPED_COLUMN)} per keystroke ms: ${keystrokeTimes(typed)}`);
}

// --- message text -----------------------------------------------------------
// A Zipf-like vocabulary: a few very common words, a long tail of rare ones.
const syllables = "ra don re gard bi ke shi pped or der in vo ice ta mu ller ber lin pa ket lie fer ung zahl".split(
  " ",
);
const spell = (number: number): string =>
  number > 0 ? (syllables[number % syllables.length] ?? "") + spell(Math.floor(number / syllables.length)) : "";
const vocabulary = Array.from({ length: VOCABULARY_SIZE }, (_, i) => spell(i + SPELLING_OFFSET));
const zipf = (): string => vocabulary[Math.floor(vocabulary.length * Math.random() ** ZIPF_EXPONENT)] ?? "";

const textOf = (id: number): IndexEntry => {
  const distinct = new Set(Array.from({ length: WORDS_PER_TEXT }, zipf));
  const phrase = id % PHRASE_EVERY === 0 ? ["radon", "regard"] : [];
  return [`m${id}`, [...new Set([...distinct, ...phrase])]];
};

const body = createBodyIndex();
const indexedAt = performance.now();
for (let start = 0; start < count; start += BATCH_SIZE) {
  const ids = Array.from({ length: Math.min(count, start + BATCH_SIZE) - start }, (_, i) => start + i);
  body.addAll(ids.map(textOf));
}
// As the text service does once the stored texts are loaded.
body.pack();
// Typed arrays live outside the JS heap: count them too.
const heap = (process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers) / BYTES_PER_MB;
console.log(
  `indexed text of ${count} messages (~${WORDS_PER_TEXT} distinct words each) in ${fixed(msSince(indexedAt), 0, 0)} ms, heap ${fixed(heap, 0, 0)} MB`,
);

const TEXT_QUERIES = [
  "rad",
  "radon",
  "radon regard",
  "radon reg",
  '"radon regard"',
  "ra",
  "from:anna radon",
  "zzzq",
  "invoice",
];
for (const input of TEXT_QUERIES) {
  // A new version of the body index: no cached matches for the cold run.
  body.addAll([["bump", ["bump"]]]);
  const coldAt = performance.now();
  search(records, parseQuery(input), { body });
  const coldMs = msSince(coldAt);
  const { ms, total } = timeSearch(input, { body });
  console.log(
    `with text ${JSON.stringify(input).padEnd(TEXT_QUERY_COLUMN)} cold ${fixed(coldMs, TEXT_TIME_COLUMN)} ms, warm ${fixed(ms, TEXT_TIME_COLUMN)} ms  ${total} hits`,
  );
}
for (const typed of ["radon regard", "invoice march"]) {
  console.log(
    `typing with text ${JSON.stringify(typed).padEnd(TEXT_TYPED_COLUMN)} per keystroke ms: ${keystrokeTimes(typed, { body })}`,
  );
}
