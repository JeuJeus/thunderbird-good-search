// SPDX-License-Identifier: AGPL-3.0-or-later

import type { MailFolder, MessageHeader } from "../thunderbird.ts";

/**
 * A message as the index stores it. `account`, `tagNames` and `discarded` are
 * not in Thunderbird's header: the index service adds them (background/labels.ts).
 */
export interface MessageRecord {
  readonly id: number;
  readonly headerMessageId: string;
  readonly subject: string;
  readonly author: string;
  readonly recipients: string;
  /** Milliseconds since the epoch; 0 when unknown. */
  readonly date: number;
  readonly read: boolean;
  readonly flagged: boolean;
  /** Tag keys, as in the header. */
  readonly tags: readonly string[];
  /** Only the headers were downloaded (a POP option): there is no text to read. */
  readonly headersOnly: boolean;
  readonly folderId?: string | undefined;
  readonly accountId?: string | undefined;
  /** The folder path without leading slash ("INBOX/Lists"). */
  readonly folder: string;
  /** The account's name. */
  readonly account?: string;
  readonly tagNames?: readonly string[];
  /** In a Trash or Junk folder, or a folder below one. */
  readonly discarded?: boolean;
}

/**
 * Whether a record id comes from an earlier Thunderbird session. Thunderbird's
 * ids last one session and start at 1, so records carried over from an earlier
 * session get negative ids: they can be searched, but their message has to be
 * looked up again (by folder and Message-ID) before it can be opened or read.
 */
export const isCarriedOver = (id: number): boolean => id < 0;

/** Where a record lives: what `in:` and the exclusion settings look at. */
export interface Place {
  readonly accountId?: string | undefined;
  readonly account?: string | undefined;
  readonly folder: string;
}

const joinAddresses = (...lists: readonly (readonly string[])[]): string => lists.flat().filter(Boolean).join(", ");

/**
 * Header fields are cut at these lengths. Matching costs time per character on
 * every keystroke, so one message with a huge To list would slow every search.
 */
export const MAX_FIELD_LENGTH = { subject: 1000, author: 1000, recipients: 10_000 } as const;

const capped = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/** A folder path in canonical form: no leading or trailing slashes ("INBOX/Lists"). */
export const folderPath = (path: string | null | undefined): string => (path ?? "").replace(/^\/+|\/+$/g, "");

/**
 * Where a message lives, as `in:` matches it: "Account/INBOX/Lists", or just the
 * folder path while the account name is unknown.
 */
export const placeOf = ({ account, folder }: Place): string => (account ? `${account}/${folder}` : folder);

export const TAG_SEPARATOR = ", ";

/** A record's tag names as one string, as `tag:` matches them. */
export const tagTextOf = ({ tagNames }: Pick<MessageRecord, "tagNames">): string =>
  (tagNames ?? []).join(TAG_SEPARATOR);

const timeOf = (date: MessageHeader["date"]): number => (date ? new Date(date).getTime() : 0);

/** Map a Thunderbird MessageHeader onto the plain record the index stores. */
export const toRecord = (header: MessageHeader): MessageRecord => ({
  id: header.id,
  headerMessageId: header.headerMessageId ?? "",
  subject: capped(header.subject ?? "", MAX_FIELD_LENGTH.subject),
  author: capped(header.author ?? "", MAX_FIELD_LENGTH.author),
  recipients: capped(recipientsOf(header), MAX_FIELD_LENGTH.recipients),
  date: timeOf(header.date),
  read: Boolean(header.read),
  flagged: Boolean(header.flagged),
  tags: header.tags ?? [],
  headersOnly: Boolean(header.headersOnly),
  ...placeFieldsOf(header.folder),
});

/** To, Cc and Bcc of a header, as one list. */
const recipientsOf = ({ recipients, ccList, bccList }: MessageHeader): string =>
  joinAddresses(recipients ?? [], ccList ?? [], bccList ?? []);

/** Where a message lives, from its header's folder (missing for messages outside folders). */
const placeFieldsOf = (folder: MailFolder | undefined): Pick<MessageRecord, "folderId" | "accountId" | "folder"> => ({
  folderId: folder?.id,
  accountId: folder?.accountId,
  folder: folderPath(folder?.path),
});
