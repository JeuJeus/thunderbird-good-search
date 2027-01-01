import { test } from "node:test";
import assert from "node:assert/strict";
import { FEEDBACK_ADDRESS, feedbackMail } from "../../src/core/feedback.ts";

test("the feedback mail goes to the feedback address, with versions and system at the end of its text", () => {
  const mail = feedbackMail({ addonVersion: "0.1.0", thunderbirdVersion: "140.2.0", os: "linux", arch: "x86-64" });
  assert.deepEqual(mail.to, [FEEDBACK_ADDRESS]);
  assert.equal(mail.subject, "Good Search 0.1.0: feedback");
  assert.match(mail.plainTextBody, /^What happened/);
  assert.match(mail.plainTextBody, /\nGood Search 0\.1\.0\nThunderbird 140\.2\.0\nlinux x86-64$/);
  assert.equal(mail.isPlainText, true);
});
