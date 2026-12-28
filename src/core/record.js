// SPDX-License-Identifier: AGPL-3.0-or-later

const joinAddresses = (...lists) => lists.flat().filter(Boolean).join(", ");

/** A folder path in canonical form: no leading or trailing slashes ("INBOX/Lists"). */
export const folderPath = (path) => (path ?? "").replace(/^\/+|\/+$/g, "");

/**
 * Where a message lives, as `in:` matches it: "Account/INBOX/Lists", or just the
 * folder path while the account name is unknown.
 */
export const placeOf = ({ account, folder }) => (account ? `${account}/${folder}` : folder);

/**
 * Map a Thunderbird MessageHeader onto the plain record the index stores.
 * `account` (the account's name) is not in the header: the index service adds it.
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
  folderId: header.folder?.id,
  accountId: header.folder?.accountId,
  folder: folderPath(header.folder?.path),
});
