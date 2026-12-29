import { test } from "node:test";
import assert from "node:assert/strict";
import { createSearchSession } from "../../src/core/session.ts";
import { prepare, type PreparedEntry } from "../../src/core/search.ts";
import { messageRecord } from "../fakes/records.ts";
import { recorder } from "../fakes/recorder.ts";

const rec = (id: number, subject: string): PreparedEntry => prepare(messageRecord({ id, subject, date: id }));

const spyOn = (records: readonly PreparedEntry[]) => {
  const seen = recorder<number>();
  return {
    seen,
    source: () => ({ version: 1, entries: records }),
    track: (entries: readonly PreparedEntry[]) => {
      seen.add(entries.length);
    },
  };
};

test("narrows refining queries to the previous matches", () => {
  const records = [rec(1, "invoice"), rec(2, "invite"), rec(3, "other")];
  const spy = spyOn(records);
  const session = createSearchSession({ onScan: spy.track });
  session.search(spy.source(), "in");
  session.search(spy.source(), "inv");
  const result = session.search(spy.source(), "invo");
  assert.deepEqual(spy.seen.all(), [3, 2, 2]);
  assert.deepEqual(
    result.results.map((r) => r.record.id),
    [1],
  );
});

test("starts over when the query is not a refinement", () => {
  const records = [rec(1, "invoice"), rec(2, "other")];
  const spy = spyOn(records);
  const session = createSearchSession({ onScan: spy.track });
  session.search(spy.source(), "invoice");
  session.search(spy.source(), "oth");
  assert.deepEqual(spy.seen.all(), [2, 2]);
});

test("starts over when the index changed", () => {
  const session = createSearchSession();
  session.search({ version: 1, entries: [rec(1, "invoice")] }, "in");
  const result = session.search({ version: 2, entries: [rec(1, "invoice"), rec(2, "invite")] }, "inv");
  assert.equal(result.total, 2);
});

test("with message text, a short word does not narrow a longer one: its text matches were never looked up", async () => {
  const { createBodyIndex, tokenize } = await import("../../src/core/body-index.ts");
  const body = createBodyIndex();
  body.addAll([["m1", tokenize("the invoice is attached"), []]]);
  const records = [
    prepare(messageRecord({ id: 1, headerMessageId: "m1", subject: "hello", date: 1 })),
    prepare(messageRecord({ id: 2, headerMessageId: "m2", subject: "invite", date: 2 })),
  ];
  const session = createSearchSession();
  const index = { version: 1, entries: records };
  assert.equal(session.search(index, "in", { body }).total, 1);
  assert.equal(session.search(index, "inv", { body }).total, 2);
  assert.equal(session.search(index, "invo", { body }).total, 1);
});
