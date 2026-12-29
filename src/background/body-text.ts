// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads a message once, with messages.getFull, for both its text and the names
// of its attachments: one parse per message, however much is taken from it.
//
// Encrypted mail (OpenPGP, S/MIME) is never decrypted: its text must not end up
// stored in clear. getFull decrypts by default, so it is asked not to, and a
// message that still looks encrypted yields no text at all.

import type { MessagePart, Messenger } from "../thunderbird.ts";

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

interface Found {
  readonly texts: readonly (MessagePart & { readonly body: string })[];
  readonly attachments: readonly string[];
}

const NOTHING: Found = { texts: [], attachments: [] };

const both = (a: Found, b: Found): Found => ({
  texts: [...a.texts, ...b.texts],
  attachments: [...a.attachments, ...b.attachments],
});

/** The inline text parts and the attachments of a MIME tree, attachments not descended into. */
const walk = (part: MessagePart): Found => {
  if (isAttachment(part)) return { texts: [], attachments: [part.name ?? ""] };
  if (part.parts?.length) return part.parts.map(walk).reduce(both, NOTHING);
  return typeof part.body === "string" ? { texts: [{ ...part, body: part.body }], attachments: [] } : NOTHING;
};

export interface MessageText {
  readonly text: string;
  readonly attachments: readonly string[];
  readonly encrypted?: true;
}

/**
 * The readable text of a message, whitespace collapsed (its plain-text parts,
 * or, if it has none, its HTML parts converted to plain text), and the file
 * names of its attachments ("" for an unnamed one). An encrypted message has
 * no text and, as they cannot be seen without decrypting it, no attachments:
 * `{text: "", attachments: [], encrypted: true}`.
 */
export const readMessage = async (
  api: Pick<Messenger, "messages" | "messengerUtilities">,
  messageId: number,
): Promise<MessageText> => {
  const root = await api.messages.getFull(messageId, { decrypt: false });
  if (isEncrypted(root)) return { text: "", attachments: [], encrypted: true };
  const { texts, attachments } = walk(root);
  const bodyOf = (part: { readonly body: string }): string => part.body.slice(0, MAX_PART_LENGTH);
  const plain = texts.filter((part) => typeOf(part) === PLAIN).map(bodyOf);
  const contents = plain.length
    ? plain
    : await Promise.all(
        texts
          .filter((part) => CONVERTIBLE.has(typeOf(part)))
          .map((part) => api.messengerUtilities.convertToPlainText(bodyOf(part))),
      );
  return { text: contents.join("\n").replace(/\s+/g, " ").trim(), attachments };
};
