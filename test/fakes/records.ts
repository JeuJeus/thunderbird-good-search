// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import type { MessageRecord } from "../../src/core/record.ts";

/** A complete record: what a test does not care about is empty. */
export const messageRecord = (fields: Partial<MessageRecord> & Pick<MessageRecord, "id">): MessageRecord => ({
  headerMessageId: "",
  subject: "",
  author: "",
  recipients: "",
  date: 0,
  read: true,
  flagged: false,
  tags: [],
  headersOnly: false,
  folder: "",
  ...fields,
});

/** `value`, which the test expects to be there. */
export const must = <T>(value: T | null | undefined, message = "expected a value"): T => {
  assert.ok(value !== null && value !== undefined, message);
  return value;
};
