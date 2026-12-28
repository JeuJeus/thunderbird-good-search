// SPDX-License-Identifier: AGPL-3.0-or-later
// Rough search benchmark on synthetic mail: node scripts/bench.js [count]
import { prepare, search } from "../src/core/search.js";
import { parseQuery } from "../src/core/query.js";

const count = Number(process.argv[2] ?? 100_000);
const words = "invoice meeting project report update weekly review budget offer contract team lunch release notes travel booking order shipped password reset newsletter".split(" ");
const names = "Anna Müller,Bob Smith,Carla Díaz,David Lee,Eva Novak,Frank Ocean,Greta Berg,Hiro Tanaka".split(",");
let seed = 1;
const rand = (n) => ((seed = (seed * 16807) % 2147483647) % n);
const pick = (list) => list[rand(list.length)];

const t0 = performance.now();
const records = Array.from({ length: count }, (_, id) =>
  prepare({
    id,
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

for (const q of ["", "i", "inv", "invoice", "inv mar", "from:anna budget", "pr rep", "is:unread offer", '"weekly review"', "zzz"]) {
  const query = parseQuery(q);
  search(records, query);
  const runs = 5;
  const start = performance.now();
  let total = 0;
  for (let i = 0; i < runs; i++) total = search(records, query).total;
  console.log(`${JSON.stringify(q).padEnd(22)} ${((performance.now() - start) / runs).toFixed(1).padStart(7)} ms  ${total} hits`);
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
  console.log(`typing ${JSON.stringify(typed).padEnd(20)} per keystroke ms: ${times.map((t) => t.toFixed(0)).join(" ")}`);
}
