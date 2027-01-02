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
// them is given: small ones, a few per message.

import { cell } from "../core/cell.ts";
import type { MessagePart, Messenger } from "../thunderbird.ts";
import type { PdfReader } from "./pdf-text.ts";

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

/** PDF attachments larger than this are not read: downloading them costs too much. */
export const MAX_PDF_BYTES = 10_485_760; // 10 MiB
/** At most this many PDF attachments of a message are read. */
export const MAX_PDFS_PER_MESSAGE = 3;
/** Each attachment's text is cut to this many characters, like the message text (body-service.ts). */
export const MAX_FILE_TEXT = 20_000;
const PDF = "application/pdf";
/** Types PDFs are often sent as, where only the name tells. */
const GENERIC_TYPES: ReadonlySet<string> = new Set(["", "application/octet-stream", "application/x-pdf"]);

/** Whether a file name looks like a PDF's: stored texts from before PDFs were read are read again if so. */
export const isPdfName = (name: string): boolean => /\.pdf$/i.test(name.trim());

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

/** The text of an attached file, and its name. */
export interface FileText {
  readonly name: string;
  readonly text: string;
}

export interface MessageText {
  readonly text: string;
  readonly attachments: readonly string[];
  /** The texts of the attachments that have one to read (PDFs); missing if none was read. */
  readonly files?: readonly FileText[];
  readonly encrypted?: true;
}

type ReadApi = Pick<Messenger, "messages" | "messengerUtilities">;

/** The PDF attachments worth reading: small enough (as far as Thunderbird says), a few. */
const pdfsOf = (attachments: readonly MessagePart[]): readonly (MessagePart & { readonly partName: string })[] =>
  attachments
    .filter((part): part is MessagePart & { readonly partName: string } => Boolean(part.partName) && isPdf(part))
    .filter((part) => (part.size ?? 0) <= MAX_PDF_BYTES)
    .slice(0, MAX_PDFS_PER_MESSAGE);

/**
 * The texts of the PDF attachments of message `messageId`, those with text.
 * A failed download fails the read (it may work later); a file that cannot be
 * read yields no text (it would not work later either).
 */
const readPdfs = async (
  api: ReadApi,
  pdf: PdfReader,
  messageId: number,
  attachments: readonly MessagePart[],
): Promise<readonly FileText[]> => {
  const files = cell<readonly FileText[]>([]);
  for (const part of pdfsOf(attachments)) {
    const file = await api.messages.getAttachmentFile(messageId, part.partName);
    if (file.size > MAX_PDF_BYTES) continue;
    const text = await pdf.text(new Uint8Array(await file.arrayBuffer()), MAX_FILE_TEXT);
    if (text) files.update((list) => [...list, { name: part.name ?? "", text }]);
  }
  return files.get();
};

/**
 * The readable text of a message, whitespace collapsed (its plain-text parts,
 * or, if it has none, its HTML parts converted to plain text), the file names
 * of its attachments ("" for an unnamed one), and with a `pdf` reader the
 * texts of its PDF attachments. An encrypted message has no text and, as they
 * cannot be seen without decrypting it, no attachments:
 * `{text: "", attachments: [], encrypted: true}`.
 */
export const readMessage = async (api: ReadApi, messageId: number, pdf?: PdfReader): Promise<MessageText> => {
  const root = await api.messages.getFull(messageId, { decrypt: false });
  if (isEncrypted(root)) return { text: "", attachments: [], encrypted: true };
  const { texts, attachments: parts } = walk(root);
  const attachments = parts.map((part) => part.name ?? "");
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
  const files = pdf ? await readPdfs(api, pdf, messageId, parts) : [];
  return files.length ? { text, attachments, files } : { text, attachments };
};
