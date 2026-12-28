// SPDX-License-Identifier: AGPL-3.0-or-later
// Rough search benchmark on synthetic mail: node scripts/bench.js [count]
import { prepare, search } from "../src/core/search.js";
import { parseQuery } from "../src/core/query.js";

const count = Number(process.argv[2] ?? 100_000);
const words =
  "invoice meeting project report update weekly review budget offer contract team lunch release notes travel booking order shipped password reset newsletter".split(
    " ",
  );
const names = "Anna Müller,Bob Smith,Carla Díaz,David Lee,Eva Novak,Frank Ocean,Greta Berg,Hiro Tanaka".split(",");
let seed = 1;
const rand = (n) => (seed = (seed * 16807) % 2147483647) % n;
const pick = (list) => list[rand(list.length)];

const t0 = performance.now();
const records = Array.from({ length: count }, (_, id) =>
  prepare({
    id,
    headerMessageId: `m${id}`,
    subject: `Re: ${pick(words)} ${pick(words)} ${pick(words)} #${rand(10000)}`,
    author: `${pick(names)} <${pick(words)}@example.com>`,
    recipients: `${pick(names)} <me@example.com>, ${pick(names)} <team@example.com>`,
    folder: pick(["INBOX", "INBOX/Work", "Archive/2024", "Sent", "Lists/dev"]),
    date: Date.now() - rand(3e10),
    read: rand(3) > 0,
    flagged: rand(20) === 0,
  }),
);
console.log(`prepared ${count} records in ${(performance.now() - t0).toFixed(0)} ms`);

for (const q of [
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
]) {
  const query = parseQuery(q);
  search(records, query);
  const runs = 5;
  const start = performance.now();
  let total = 0;
  for (let i = 0; i < runs; i++) total = search(records, query).total;
  console.log(
    `${JSON.stringify(q).padEnd(22)} ${((performance.now() - start) / runs).toFixed(1).padStart(7)} ms  ${total} hits`,
  );
}

const { createSearchSession } = await import("../src/core/session.js");
for (const typed of ["invoice march", "from:anna budget", "pr rep"]) {
  const session = createSearchSession();
  const index = { version: 1, entries: records };
  const times = [];
  for (let i = 1; i <= typed.length; i++) {
    const start = performance.now();
    session.search(index, typed.slice(0, i));
    times.push(performance.now() - start);
  }
  console.log(
    `typing ${JSON.stringify(typed).padEnd(20)} per keystroke ms: ${times.map((t) => t.toFixed(0)).join(" ")}`,
  );
}

// --- message text -----------------------------------------------------------
const { createBodyIndex } = await import("../src/core/body-index.js");
// A Zipf-like vocabulary: a few very common words, a long tail of rare ones.
const syllables = "ra don re gard bi ke shi pped or der in vo ice ta mu ller ber lin pa ket lie fer ung zahl".split(
  " ",
);
const vocabulary = Array.from({ length: 200_000 }, (_, i) => {
  let word = "";
  for (let n = i + 7; n > 0; n = Math.floor(n / syllables.length)) word += syllables[n % syllables.length];
  return word;
});
const zipf = () => vocabulary[Math.floor(vocabulary.length * Math.random() ** 3)];
const body = createBodyIndex();
const t1 = performance.now();
for (let start = 0; start < count; start += 1000) {
  const batch = [];
  for (let id = start; id < Math.min(count, start + 1000); id++) {
    const words = new Set(Array.from({ length: 200 }, zipf));
    if (id % 1000 === 0) words.add("radon").add("regard");
    batch.push([`m${id}`, [...words]]);
  }
  body.addAll(batch);
}
const heap = process.memoryUsage().heapUsed / 2 ** 20;
console.log(
  `indexed text of ${count} messages (~200 distinct words each) in ${(performance.now() - t1).toFixed(0)} ms, heap ${heap.toFixed(0)} MB`,
);

for (const q of [
  "rad",
  "radon",
  "radon regard",
  "radon reg",
  '"radon regard"',
  "ra",
  "from:anna radon",
  "zzzq",
  "invoice",
]) {
  const query = parseQuery(q);
  const runs = 5;
  const cold = performance.now();
  body.addAll([["bump", ["bump"]]]); // new version: no cached matches
  let total = search(records, query, { body }).total;
  const coldMs = performance.now() - cold;
  const start = performance.now();
  for (let i = 0; i < runs; i++) total = search(records, query, { body }).total;
  console.log(
    `with text ${JSON.stringify(q).padEnd(18)} cold ${coldMs.toFixed(1).padStart(6)} ms, warm ${((performance.now() - start) / runs).toFixed(1).padStart(6)} ms  ${total} hits`,
  );
}
for (const typed of ["radon regard", "invoice march"]) {
  const session = createSearchSession();
  const index = { version: 1, entries: records };
  const times = [];
  for (let i = 1; i <= typed.length; i++) {
    const start = performance.now();
    session.search(index, typed.slice(0, i), { body });
    times.push(performance.now() - start);
  }
  console.log(
    `typing with text ${JSON.stringify(typed).padEnd(16)} per keystroke ms: ${times.map((t) => t.toFixed(0)).join(" ")}`,
  );
}
