// SPDX-License-Identifier: AGPL-3.0-or-later

const PLAIN = "text/plain";
const CONVERTIBLE = new Set(["text/html", "text/enriched", "text/richtext"]);

const typeOf = (part) => (part.contentType ?? "").split(";")[0].trim().toLowerCase();

/**
 * The readable text of a message, whitespace collapsed: its plain-text parts,
 * or, if it has none, its HTML parts converted to plain text.
 */
export const extractText = async (api, messageId) => {
  const parts = await api.messages.listInlineTextParts(messageId);
  const plain = parts.filter((part) => typeOf(part) === PLAIN).map((part) => part.content);
  const texts = plain.length
    ? plain
    : await Promise.all(
        parts
          .filter((part) => CONVERTIBLE.has(typeOf(part)))
          .map((part) => api.messengerUtilities.convertToPlainText(part.content)),
      );
  return texts.join("\n").replace(/\s+/g, " ").trim();
};
