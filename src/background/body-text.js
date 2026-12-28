// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads a message once, with messages.getFull, for both its text and the names
// of its attachments: one parse per message, however much is taken from it.

const PLAIN = "text/plain";
const CONVERTIBLE = new Set(["text/html", "text/enriched", "text/richtext"]);

/**
 * Each text part is cut to this many characters before it is converted and
 * cleaned up: only the first 20,000 characters of the text are kept anyway
 * (body-service.js), and HTML takes many more characters than the text it shows.
 */
export const MAX_PART_LENGTH = 200_000;

const typeOf = (part) => (part.contentType ?? "").split(";")[0].trim().toLowerCase();
const header = (part, name) => String(part.headers?.[name]?.[0] ?? "").toLowerCase();

/**
 * Whether a MIME part is an attached file: marked as one, or named. Named parts
 * with a Content-ID are embedded in the HTML (logos in signatures, pasted
 * images) and do not count. "inline" alone says little: Apple Mail sends photos so.
 */
export const isAttachment = (part) =>
  header(part, "content-disposition").startsWith("attachment") || (Boolean(part.name) && !header(part, "content-id"));

/** The inline text parts and the attachments of a MIME tree, attachments not descended into. */
const walk = (part, found = { texts: [], attachments: [] }) => {
  if (isAttachment(part)) found.attachments.push(part.name || "");
  else if (part.parts?.length) part.parts.forEach((child) => walk(child, found));
  else if (typeof part.body === "string") found.texts.push(part);
  return found;
};

/**
 * The readable text of a message, whitespace collapsed (its plain-text parts,
 * or, if it has none, its HTML parts converted to plain text), and the file
 * names of its attachments ("" for an unnamed one).
 */
export const readMessage = async (api, messageId) => {
  const { texts, attachments } = walk(await api.messages.getFull(messageId));
  const bodyOf = (part) => part.body.slice(0, MAX_PART_LENGTH);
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
