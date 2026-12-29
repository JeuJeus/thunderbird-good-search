import { test } from "node:test";
import assert from "node:assert/strict";
import {
  segments,
  displayAuthor,
  displayPlace,
  displayTags,
  accountColors,
  ACCOUNT_COLORS,
  formatDate,
} from "../../src/core/display.ts";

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

const fmt = (date: string, now: string): string =>
  formatDate(Date.parse(date), Date.parse(now), { locale: "en-GB", timeZone: "UTC" });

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

test("displayPlace splits highlights between account and folder", () => {
  const place = displayPlace({ account: "Work", folder: "INBOX/Lists" }, [0, 1, 4, 5, 11]);
  assert.deepEqual(place.account, { text: "Work", positions: [0, 1] });
  assert.deepEqual(place.folder, { text: "INBOX/Lists", positions: [0, 6] });
});

test("displayPlace without an account name is the folder alone", () => {
  const place = displayPlace({ account: "", folder: "INBOX" }, [0]);
  assert.deepEqual(place.account, { text: "", positions: [] });
  assert.deepEqual(place.folder, { text: "INBOX", positions: [0] });
});

test("accountColors gives accounts distinct colors in folder pane order, then repeats", () => {
  const accounts = Array.from({ length: ACCOUNT_COLORS.length + 1 }, (_, i) => ({ id: `a${i}` }));
  const colors = accountColors(accounts);
  assert.equal(new Set([...colors.values()]).size, ACCOUNT_COLORS.length);
  assert.equal(colors.get("a0"), ACCOUNT_COLORS[0]);
  assert.equal(colors.get(`a${ACCOUNT_COLORS.length}`), ACCOUNT_COLORS[0]);
});

test("displayTags splits highlights between the tag names", () => {
  assert.deepEqual(displayTags(["Important", "To Do"], [0, 1, 11, 12, 14]), [
    { text: "Important", positions: [0, 1] },
    { text: "To Do", positions: [0, 1, 3] },
  ]);
  assert.deepEqual(displayTags(undefined, [1]), []);
});

test("displayAuthor stays fast on hostile input (no regex backtracking)", () => {
  const author = `a${" ".repeat(50_000)}<x`;
  const start = performance.now();
  assert.deepEqual(displayAuthor(author), { text: author, positions: [] });
  assert.ok(performance.now() - start < 100);
});
