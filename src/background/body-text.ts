// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads a message once, with messages.getFull, for both its text and the names
// of its attachments: one parse per message, however much is taken from it.
//
// Encrypted mail (OpenPGP, S/MIME) is never decrypted: its text must not end up
// stored in clear. getFull decrypts by default, so it is asked not to, and a
// message that still looks encrypted yields no text at all.
//
// PDF attachments are downloaded and read too (pdf-text.ts), if a reader for
// them is given: small ones, a few per message, within a time budget. Reading
// them is best effort: a PDF that cannot be downloaded or read now (or in
// time) leaves the message `incomplete`, to be tried again later, but its own
// text is read all the same.

import { cell } from "../core/cell.ts";
import type { MessagePart, Messenger } from "../thunderbird.ts";
import { abortable } from "./async.ts";
import type { PdfReader } from "./pdf-text.ts";
import { MAX_STORED_TEXT, type FileText } from "./store.ts";

const PLAIN = "text/plain";
const CONVERTIBLE: ReadonlySet<string> = new Set(["text/html", "text/enriched", "text/richtext"]);

/**
 * Each text part is cut to this many characters before it is converted and
 * cleaned up: only the first 20,000 characters of the text are kept anyway
 * (body-service.ts), and HTML takes many more characters than the text it shows.
 */
export const MAX_PART_LENGTH = 200_000;

/** MIME types of encrypted content (PGP/MIME, S/MIME enveloped data). */
const ENCRYPTED_TYPES: ReadonlySet<string> = new Set([
  "multipart/encrypted",
  "application/pgp-encrypted",
  "application/pkcs7-mime",
  "application/x-pkcs7-mime",
]);
/** Inline PGP: an encrypted block inside a plain text part. */
const PGP_ARMOR = "-----BEGIN PGP MESSAGE-----";

/**
 * PDF attachments larger than this, or of unknown size, are not read:
 * downloading them costs too much, and text rarely needs more.
 */
export const MAX_PDF_BYTES = 5_242_880; // 5 MiB
/** At most this many PDF attachments of a message are read. */
export const MAX_PDFS_PER_MESSAGE = 3;
/**
 * Reading the PDFs of one message gives up after this long, waiting for its
 * turn included (messages are read a few at a time, their PDFs one by one).
 */
export const PDF_BUDGET_MS = 40_000;
/** Characters that turn the direction of text around: a file name could pass for another with them. */
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;
const PDF = "application/pdf";
/** Types PDFs are often sent as, where only the name tells. */
const GENERIC_TYPES: ReadonlySet<string> = new Set(["", "application/octet-stream", "application/x-pdf"]);

/**
 * Whether a file name looks like a PDF's: stored texts from before PDFs were
 * read are read again if so. Only names are stored, so a PDF sent without
 * ".pdf" in its name is not read again.
 */
export const isPdfName = (name: string): boolean => /\.pdf$/i.test(name.trim());

/** An attachment's file name, as shown and indexed. */
const nameOf = (part: MessagePart): string => (part.name ?? "").replace(BIDI_CONTROLS, "");

const typeOf = (part: MessagePart): string => (part.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
const header = (part: MessagePart, name: string): string => (part.headers?.[name]?.[0] ?? "").toLowerCase();

/**
 * Whether a MIME part is an attached file: marked as one, or named. Named parts
 * with a Content-ID are embedded in the HTML (logos in signatures, pasted
 * images) and do not count. "inline" alone says little: Apple Mail sends photos so.
 */
export const isAttachment = (part: MessagePart): boolean =>
  header(part, "content-disposition").startsWith("attachment") || (Boolean(part.name) && !header(part, "content-id"));

const someParts = (part: MessagePart, test: (part: MessagePart) => boolean): boolean =>
  test(part) || (part.parts ?? []).some((child) => someParts(child, test));

/**
 * Whether a MIME tree (as getFull returns it) is encrypted: Thunderbird says so
 * on the root part, or a part has an encrypted type or an inline PGP block.
 */
export const isEncrypted = (root: MessagePart): boolean =>
  (root.decryptionStatus ?? "none") !== "none" ||
  someParts(
    root,
    (part) => ENCRYPTED_TYPES.has(typeOf(part)) || (typeof part.body === "string" && part.body.includes(PGP_ARMOR)),
  );

/** Whether an attachment is a PDF: by its type, or by its name if the type says nothing. */
const isPdf = (part: MessagePart): boolean =>
  typeOf(part) === PDF || (GENERIC_TYPES.has(typeOf(part)) && isPdfName(part.name ?? ""));

interface Found {
  readonly texts: readonly (MessagePart & { readonly body: string })[];
  readonly attachments: readonly MessagePart[];
}

const NOTHING: Found = { texts: [], attachments: [] };

const both = (a: Found, b: Found): Found => ({
  texts: [...a.texts, ...b.texts],
  attachments: [...a.attachments, ...b.attachments],
});

/** The inline text parts and the attachments of a MIME tree, attachments not descended into. */
const walk = (part: MessagePart): Found => {
  if (isAttachment(part)) return { texts: [], attachments: [part] };
  if (part.parts?.length) return part.parts.map(walk).reduce(both, NOTHING);
  return typeof part.body === "string" ? { texts: [{ ...part, body: part.body }], attachments: [] } : NOTHING;
};

export interface MessageText {
  readonly text: string;
  readonly attachments: readonly string[];
  /** The texts of the attachments that have one to read (PDFs). */
  readonly files: readonly FileText[];
  /** A PDF could not be read now, or in time: read the message again later. */
  readonly incomplete?: true;
  readonly encrypted?: true;
}

export interface ReadOptions {
  /** Reads the text of PDF attachments; without one they are not read. */
  readonly pdf?: PdfReader | undefined;
  readonly pdfBudgetMs?: number;
}

type ReadApi = Pick<Messenger, "messages" | "messengerUtilities">;

type PdfPart = MessagePart & { readonly partName: string; readonly size: number };

/** The PDF attachments worth reading: of a known size small enough, a few. */
const pdfsOf = (attachments: readonly MessagePart[]): readonly PdfPart[] =>
  attachments
    .filter(
      (part): part is PdfPart =>
        Boolean(part.partName) && isPdf(part) && part.size !== undefined && part.size <= MAX_PDF_BYTES,
    )
    .slice(0, MAX_PDFS_PER_MESSAGE);

interface PdfTexts {
  readonly files: readonly FileText[];
  readonly incomplete: boolean;
}

/** The text of one PDF attachment ("" for none), once downloaded, unless `signal` aborts first. */
const readPdf = async (
  api: ReadApi,
  pdf: PdfReader,
  messageId: number,
  { part, signal }: { readonly part: PdfPart; readonly signal: AbortSignal },
): Promise<string> => {
  const file = await abortable(api.messages.getAttachmentFile(messageId, part.partName), signal);
  if (file.size > MAX_PDF_BYTES) return "";
  const data = new Uint8Array(await abortable(file.arrayBuffer(), signal));
  return abortable(pdf.text(data, MAX_STORED_TEXT, signal), signal);
};

/**
 * The texts of the PDF attachments of message `messageId`, those with text,
 * and whether one could not be read: not downloaded, the worker failed, or out
 * of time. A file that cannot be read at all (broken, a password) has no text
 * and is not tried again.
 */
const readPdfs = async (
  api: ReadApi,
  pdf: PdfReader,
  messageId: number,
  { parts, budgetMs }: { readonly parts: readonly MessagePart[]; readonly budgetMs: number },
): Promise<PdfTexts> => {
  const signal = AbortSignal.timeout(budgetMs);
  const files = cell<readonly FileText[]>([]);
  const incomplete = cell(false);
  for (const part of pdfsOf(parts)) {
    const text = await readPdf(api, pdf, messageId, { part, signal }).catch(() => {
      incomplete.set(true);
      return "";
    });
    if (text) files.update((list) => [...list, { name: nameOf(part), text }]);
  }
  return { files: files.get(), incomplete: incomplete.get() };
};

/**
 * The readable text of a message, whitespace collapsed (its plain-text parts,
 * or, if it has none, its HTML parts converted to plain text), the file names
 * of its attachments ("" for an unnamed one), and with a `pdf` reader the
 * texts of its PDF attachments. An encrypted message has no text and, as they
 * cannot be seen without decrypting it, no attachments:
 * `{text: "", attachments: [], files: [], encrypted: true}`.
 */
export const readMessage = async (
  api: ReadApi,
  messageId: number,
  { pdf, pdfBudgetMs = PDF_BUDGET_MS }: ReadOptions = {},
): Promise<MessageText> => {
  const root = await api.messages.getFull(messageId, { decrypt: false });
  if (isEncrypted(root)) return { text: "", attachments: [], files: [], encrypted: true };
  const { texts, attachments: parts } = walk(root);
  const attachments = parts.map(nameOf);
  const bodyOf = (part: { readonly body: string }): string => part.body.slice(0, MAX_PART_LENGTH);
  const plain = texts.filter((part) => typeOf(part) === PLAIN).map(bodyOf);
  const contents = plain.length
    ? plain
    : await Promise.all(
        texts
          .filter((part) => CONVERTIBLE.has(typeOf(part)))
          .map((part) => api.messengerUtilities.convertToPlainText(bodyOf(part))),
      );
  const text = contents.join("\n").replace(/\s+/g, " ").trim();
  if (!pdf) return { text, attachments, files: [] };
  const { files, incomplete } = await readPdfs(api, pdf, messageId, { parts, budgetMs: pdfBudgetMs });
  return incomplete ? { text, attachments, files, incomplete } : { text, attachments, files };
};
