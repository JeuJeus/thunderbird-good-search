import { test } from "node:test";
import assert from "node:assert/strict";
import { segments, displayAuthor, formatDate } from "../../src/core/display.js";

test("segments splits text into matched and unmatched runs", () => {
  assert.deepEqual(segments("invoice", [0, 1, 2, 5]), [
    { text: "inv", match: true },
    { text: "oi", match: false },
    { text: "c", match: true },
    { text: "e", match: false },
  ]);
});

test("segments without positions is one plain run", () => {
  assert.deepEqual(segments("abc", []), [{ text: "abc", match: false }]);
  assert.deepEqual(segments("abc"), [{ text: "abc", match: false }]);
  assert.deepEqual(segments("", []), []);
});

test("displayAuthor shows only the name and shifts the highlights", () => {
  assert.deepEqual(displayAuthor('"Doe, John" <jd@example.com>', [1, 2]), { text: "Doe, John", positions: [0, 1] });
  assert.deepEqual(displayAuthor("Ann <ann@example.com>", []), { text: "Ann", positions: [] });
});

test("displayAuthor shows the full author when a highlight is in the address", () => {
  const author = "Ann <ann@example.com>";
  assert.deepEqual(displayAuthor(author, [6]), { text: author, positions: [6] });
});

test("displayAuthor falls back to the address or the raw text", () => {
  assert.deepEqual(displayAuthor("<ann@example.com>", [1]), { text: "<ann@example.com>", positions: [1] });
  assert.deepEqual(displayAuthor("ann@example.com", [0]), { text: "ann@example.com", positions: [0] });
});

const fmt = (date, now) => formatDate(Date.parse(date), Date.parse(now), { locale: "en-GB", timeZone: "UTC" });

test("formatDate: time for today, weekday this week, day and month this year, full date before", () => {
  assert.equal(fmt("2026-06-10T09:05:00Z", "2026-06-10T18:00:00Z"), "09:05");
  assert.equal(fmt("2026-06-08T09:05:00Z", "2026-06-10T18:00:00Z"), "Mon");
  assert.equal(fmt("2026-03-02T09:05:00Z", "2026-06-10T18:00:00Z"), "2 Mar");
  assert.equal(fmt("2024-03-02T09:05:00Z", "2026-06-10T18:00:00Z"), "2 Mar 2024");
});

test("formatDate: future dates are not shown as weekdays", () => {
  assert.equal(fmt("2026-06-12T09:05:00Z", "2026-06-10T18:00:00Z"), "12 Jun");
});

test("formatDate: a missing date is blank", () => {
  assert.equal(formatDate(0, Date.now()), "");
});
