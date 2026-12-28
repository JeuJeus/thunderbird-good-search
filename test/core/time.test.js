import { test } from "node:test";
import assert from "node:assert/strict";
import { recency, DAY_MS } from "../../src/core/time.js";

test("recency halves every half-life and treats future dates as new", () => {
  const now = 100 * DAY_MS;
  assert.equal(recency(now, now, 30), 1);
  assert.equal(recency(now - 30 * DAY_MS, now, 30), 0.5);
  assert.equal(recency(now + DAY_MS, now, 30), 1);
});
