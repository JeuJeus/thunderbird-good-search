// SPDX-License-Identifier: AGPL-3.0-or-later

const joinAddresses = (...lists) => lists.flat().filter(Boolean).join(", ");

/** A folder path in canonical form: no leading or trailing slashes ("INBOX/Lists"). */
export const folderPath = (path) => (path ?? "").replace(/^\/+|\/+$/g, "");

/**
 * Where a message lives, as `in:` matches it: "Account/INBOX/Lists", or just the
 * folder path while the account name is unknown.
 */
export const placeOf = ({ account, folder }) => (account ? `${account}/${folder}` : folder);

export const TAG_SEPARATOR = ", ";

/** A record's tag names as one string, as `tag:` matches them. */
export const tagTextOf = ({ tagNames }) => (tagNames ?? []).join(TAG_SEPARATOR);

/**
 * Map a Thunderbird MessageHeader onto the plain record the index stores.
 * `account` (the account's name) and `tagNames` are not in the header: the index
 * service adds them (background/labels.js).
 */
export const toRecord = (header) => ({
  id: header.id,
  headerMessageId: header.headerMessageId ?? "",
  subject: header.subject ?? "",
  author: header.author ?? "",
  recipients: joinAddresses(header.recipients ?? [], header.ccList ?? [], header.bccList ?? []),
  date: header.date ? new Date(header.date).getTime() : 0,
  read: Boolean(header.read),
  flagged: Boolean(header.flagged),
  tags: header.tags ?? [],
  // Only the headers were downloaded (a POP option): there is no text to read.
  headersOnly: Boolean(header.headersOnly),
  folderId: header.folder?.id,
  accountId: header.folder?.accountId,
  folder: folderPath(header.folder?.path),
});
