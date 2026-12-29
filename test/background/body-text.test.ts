import { test } from "node:test";
import assert from "node:assert/strict";
import { readMessage, isAttachment, isEncrypted, MAX_PART_LENGTH } from "../../src/background/body-text.ts";
import { fakeApi, folder, header, type FakeMessage } from "../fakes/thunderbird.ts";

const inbox = folder("INBOX");
const read = (extra: Partial<FakeMessage>) =>
  readMessage(fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox, extra)] } }), 1);
const textOf = async (parts: FakeMessage["parts"] & object): Promise<string> => (await read({ parts })).text;

test("prefers the plain-text parts, whitespace collapsed", async () => {
  const text = await textOf([
    { contentType: "text/plain", content: "Your Radon\n\n  Regard" },
    { contentType: "text/html", content: "<p>ignored</p>" },
    { contentType: "text/plain; charset=utf-8", content: "is shipped" },
  ]);
  assert.equal(text, "Your Radon Regard is shipped");
});

test("converts HTML-only messages to plain text", async () => {
  assert.equal(await textOf([{ contentType: "TEXT/HTML", content: "<p>Radon <b>Regard</b></p>" }]), "Radon Regard");
});

test("messages without text parts have no text; calendars are skipped", async () => {
  assert.equal(await textOf([]), "");
  assert.equal(await textOf([{ contentType: "text/calendar", content: "BEGIN:VCALENDAR" }]), "");
});

test("lists attachments by file name and leaves their content out of the text", async () => {
  const mime = {
    contentType: "multipart/mixed",
    parts: [
      {
        contentType: "multipart/related",
        parts: [
          { contentType: "text/html", body: "<p>See attached</p>" },
          { contentType: "image/png", name: "logo.png", headers: { "content-id": ["<logo@x>"] } },
        ],
      },
      {
        contentType: "text/plain",
        name: "notes.txt",
        body: "secret",
        headers: { "content-disposition": ["attachment"] },
      },
      { contentType: "application/pdf", name: "invoice.pdf" },
      {
        contentType: "message/rfc822",
        headers: { "content-disposition": ['attachment; filename="fwd.eml"'] },
        parts: [{ contentType: "text/plain", body: "forwarded" }],
      },
    ],
  };
  assert.deepEqual(await read({ mime }), { text: "See attached", attachments: ["notes.txt", "invoice.pdf", ""] });
});

test("isAttachment: marked or named files, but not parts embedded by Content-ID", () => {
  assert.equal(isAttachment({ name: "a.pdf" }), true);
  assert.equal(isAttachment({ headers: { "content-disposition": ["Attachment"] } }), true);
  assert.equal(isAttachment({ name: "logo.png", headers: { "content-id": ["<x>"] } }), false);
  assert.equal(isAttachment({ name: "photo.jpg", headers: { "content-disposition": ["inline"] } }), true);
  assert.equal(isAttachment({ contentType: "text/plain", body: "hi" }), false);
});

test("cuts huge text parts before working on them", async () => {
  const text = await textOf([{ contentType: "text/plain", content: "word ".repeat(MAX_PART_LENGTH) }]);
  assert.ok(text.length <= MAX_PART_LENGTH);
});

test("encrypted messages are never decrypted and yield no text", async () => {
  const message = await read({ encrypted: true, body: "the secret plan", attachments: ["plan.pdf"] });
  assert.deepEqual(message, { text: "", attachments: [], encrypted: true });
});

test("isEncrypted: Thunderbird's decryption status, encrypted MIME types, or an inline PGP block", () => {
  assert.equal(isEncrypted({ contentType: "text/plain", body: "hi", decryptionStatus: "none" }), false);
  assert.equal(isEncrypted({ contentType: "text/plain", body: "hi" }), false);
  assert.equal(isEncrypted({ contentType: "text/plain", body: "hi", decryptionStatus: "success" }), true);
  assert.equal(isEncrypted({ contentType: "multipart/mixed", decryptionStatus: "fail", parts: [] }), true);
  assert.equal(
    isEncrypted({ contentType: 'multipart/encrypted; protocol="application/pgp-encrypted"', parts: [] }),
    true,
  );
  assert.equal(isEncrypted({ contentType: "application/pkcs7-mime; smime-type=enveloped-data" }), true);
  assert.equal(
    isEncrypted({
      contentType: "multipart/alternative",
      parts: [{ contentType: "text/plain", body: "-----BEGIN PGP MESSAGE-----\nhQEMA" }],
    }),
    true,
  );
});
