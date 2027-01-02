import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readMessage,
  isAttachment,
  isEncrypted,
  MAX_PART_LENGTH,
  MAX_PDF_BYTES,
  MAX_PDFS_PER_MESSAGE,
} from "../../src/background/body-text.ts";
import { cell } from "../../src/core/cell.ts";
import { fakePdfReader } from "../fakes/pdf.ts";
import type { MessagePart } from "../../src/thunderbird.ts";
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
  assert.deepEqual(await read({ mime }), {
    text: "See attached",
    attachments: ["notes.txt", "invoice.pdf", ""],
    files: [],
  });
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
  assert.deepEqual(message, { text: "", attachments: [], files: [], encrypted: true });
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

const withPdfs = async (extra: Partial<FakeMessage>) => {
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox, extra)] } });
  const pdf = fakePdfReader();
  return { read: await readMessage(api, 1, { pdf }), api, pdf };
};

test("reads the text of PDF attachments, by type or by name, and no other files", async () => {
  const mime = {
    contentType: "multipart/mixed",
    parts: [
      { contentType: "text/plain", body: "See attached" },
      { contentType: "application/pdf", name: "Rechnung", partName: "1.2", size: 10 },
      { contentType: "application/octet-stream", name: "offer.PDF", partName: "1.3", size: 10 },
      { contentType: "image/png", name: "photo.pdf.png", partName: "1.4", size: 10 },
      { contentType: "text/csv", name: "table.csv", partName: "1.5", size: 10 },
    ],
  };
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox, { mime })] } });
  const pdf = { text: (_: Uint8Array, __: number) => Promise.resolve("radon regard") };
  const files = cell<readonly (readonly [number, string])[]>([]);
  const spied = {
    ...api,
    messages: {
      ...api.messages,
      getAttachmentFile: (id: number, partName: string) => {
        files.update((list) => [...list, [id, partName]]);
        return Promise.resolve(new Blob(["%PDF"]));
      },
    },
  };
  const read = await readMessage(spied, 1, { pdf });
  assert.deepEqual(files.get(), [
    [1, "1.2"],
    [1, "1.3"],
  ]);
  assert.deepEqual(read.files, [
    { name: "Rechnung", text: "radon regard" },
    { name: "offer.PDF", text: "radon regard" },
  ]);
  assert.equal(read.text, "See attached");
});

test("PDF attachments too large, past the first few, or without text are left out", async () => {
  const big = "x".repeat(MAX_PDF_BYTES + 1);
  const names = ["big.pdf", "scan.pdf", ...Array.from({ length: MAX_PDFS_PER_MESSAGE }, (_, i) => `${i}.pdf`)];
  const files = { "big.pdf": big, "scan.pdf": "", "0.pdf": "zero", "1.pdf": "one", "2.pdf": "two" };
  const { read, api } = await withPdfs({ body: "hi", attachments: names, files });
  assert.deepEqual(
    api.fileRequests.map(([, part]) => part),
    ["1.3", "1.4", "1.5"],
    "the big one is not downloaded; only the first few are",
  );
  assert.deepEqual(read.files, [
    { name: "0.pdf", text: "zero" },
    { name: "1.pdf", text: "one" },
  ]);
  assert.deepEqual(read.attachments, names);
});

test("without a PDF reader, or with no PDF attached, nothing is downloaded", async () => {
  const api = fakeApi({
    folders: [inbox],
    messages: { INBOX: [header(1, inbox, { attachments: ["a.pdf"], files: { "a.pdf": "radon" } })] },
  });
  assert.deepEqual((await readMessage(api, 1)).files, []);
  assert.deepEqual(api.fileRequests, []);
  const { read, api: other } = await withPdfs({ body: "hi", attachments: ["a.txt"], files: { "a.txt": "x" } });
  assert.deepEqual(read.files, []);
  assert.deepEqual(other.fileRequests, []);
});

test("the PDFs of an encrypted message are not read", async () => {
  const { read, api } = await withPdfs({ encrypted: true, attachments: ["a.pdf"], files: { "a.pdf": "radon" } });
  assert.equal(read.encrypted, true);
  assert.deepEqual(api.fileRequests, []);
});

const pdfPart = (name: string, extra: Partial<MessagePart> = {}): MessagePart => ({
  contentType: "application/pdf",
  name,
  partName: "1.2",
  size: 10,
  ...extra,
});
const withMime = (parts: readonly MessagePart[]) =>
  fakeApi({
    folders: [inbox],
    messages: {
      INBOX: [
        header(1, inbox, {
          mime: { contentType: "multipart/mixed", parts: [{ contentType: "text/plain", body: "hi" }, ...parts] },
        }),
      ],
    },
  });

test("a PDF of unknown size is not downloaded", async () => {
  const { size: _, ...unsized } = pdfPart("a.pdf");
  const api = withMime([unsized]);
  const read = await readMessage(api, 1, { pdf: fakePdfReader() });
  assert.deepEqual(read.files, []);
  assert.deepEqual(api.fileRequests, []);
});

test("a PDF that cannot be downloaded leaves the message incomplete, its text read all the same", async () => {
  const api = withMime([pdfPart("a.pdf")]);
  const read = await readMessage(api, 1, { pdf: fakePdfReader() });
  assert.equal(read.text, "hi");
  assert.equal(read.incomplete, true);
});

test("PDFs not read within the budget leave the message incomplete", async () => {
  const mail = header(1, inbox, {
    body: "hi",
    attachments: ["a.pdf", "b.pdf"],
    files: { "a.pdf": "aa", "b.pdf": "bb" },
  });
  const api = fakeApi({ folders: [inbox], messages: { INBOX: [mail] } });
  const late = (): Promise<string> =>
    new Promise((resolve) => {
      setTimeout(() => {
        resolve("late");
      }, 200);
    });
  const read = await readMessage(api, 1, { pdf: { text: late }, pdfBudgetMs: 20 });
  assert.equal(read.text, "hi");
  assert.deepEqual(read.files, []);
  assert.equal(read.incomplete, true);
});

test("characters that turn text direction around are left out of file names", async () => {
  const { read } = await withPdfs({ attachments: ["invoice\u202Efdp.exe"], files: {} });
  assert.deepEqual(read.attachments, ["invoicefdp.exe"]);
});
