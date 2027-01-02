// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A small in-memory stand-in for the parts of Thunderbird's MailExtension API we use.
// Fakes record what they are asked (`listed`, `textRequests`), so they keep state.

import type {
  Listenable,
  MailFolder,
  MessageHeader,
  MessageList,
  MessagePart,
  Messenger,
} from "../../src/thunderbird.ts";

/** An event the test can fire; resolves when every listener's promise has. */
export interface FakeEvent<A extends readonly unknown[]> extends Listenable<(...args: A) => void | Promise<void>> {
  readonly fire: (...args: A) => Promise<unknown>;
  readonly listeners: readonly ((...args: A) => void | Promise<void>)[];
}

export const event = <A extends readonly unknown[] = []>(): FakeEvent<A> => {
  const listeners: ((...args: A) => void | Promise<void>)[] = [];
  return {
    addListener: (fn) => {
      listeners.push(fn);
    },
    fire: (...args) => Promise.all(listeners.map((fn) => Promise.resolve(fn(...args)))),
    listeners,
  };
};

export const folder = (id: string, extra: Partial<MailFolder> = {}): MailFolder => ({
  id,
  accountId: "acc",
  name: id,
  path: `/${id}`,
  ...extra,
});

/** A message as the fake serves it: a header, and what getFull makes of it. */
export interface FakeMessage extends MessageHeader {
  /** Its MIME tree, as getFull returns it. */
  readonly mime?: MessagePart;
  /** Its text parts: [{contentType, content}]. */
  readonly parts?: readonly { readonly contentType: string; readonly content: string }[];
  /** Its text/plain text. */
  readonly body?: string;
  /** The file names of its attachments. */
  readonly attachments?: readonly string[];
  /** What getAttachmentFile serves for an attachment, by its file name; "" for the others. */
  readonly files?: Readonly<Record<string, string>>;
  /** getFull fails for it. */
  readonly unreadable?: boolean;
  /** It is decrypted like Thunderbird does, unless asked not to. */
  readonly encrypted?: boolean;
}

export const header = (id: number, folderObj?: MailFolder, extra: Partial<FakeMessage> = {}): FakeMessage => ({
  id,
  headerMessageId: `${id}@example.com`,
  subject: `Subject ${id}`,
  author: "Ann <ann@example.com>",
  recipients: ["me@example.com"],
  ccList: [],
  bccList: [],
  date: new Date(Date.UTC(2026, 0, 1) + id * 1000),
  read: true,
  flagged: false,
  ...(folderObj ? { folder: folderObj } : {}),
  ...extra,
});

const chunk = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size)).map((page) =>
    page.map((item) => ({ ...item })),
  );

/** The encrypted MIME tree getFull returns when asked not to decrypt. */
const ENCRYPTED: MessagePart = {
  contentType: "multipart/encrypted",
  decryptionStatus: "skipped",
  parts: [
    { contentType: "application/pgp-encrypted", body: "Version: 1" },
    { contentType: "application/octet-stream", name: "encrypted.asc", body: "-----BEGIN PGP MESSAGE-----" },
  ],
};

/** The part name of attachment `i` in the tree mimeOf() builds. */
const attachmentPart = (i: number): string => `1.${i + 2}`;

/** The MIME tree of a message built from its text `parts` (or `body`) and its `attachments`. */
const mimeOf = (message: FakeMessage): MessagePart => {
  const texts =
    message.parts ?? (message.body === undefined ? [] : [{ contentType: "text/plain", content: message.body }]);
  return {
    contentType: "multipart/mixed",
    ...(message.encrypted ? { decryptionStatus: "success" } : {}),
    parts: [
      ...texts.map(({ contentType, content }) => ({ contentType, body: content })),
      ...(message.attachments ?? []).map((name, i) => ({
        contentType: "application/octet-stream",
        name,
        partName: attachmentPart(i),
        size: (message.files?.[name] ?? "").length,
        headers: { "content-disposition": ["attachment"] },
      })),
    ],
  };
};

type FakeMessenger = Pick<Messenger, "folders" | "messages" | "messengerUtilities">;

export interface FakeApi {
  readonly listed: readonly string[];
  readonly textRequests: readonly number[];
  /** The attachments downloaded: [message id, part name]. */
  readonly fileRequests: readonly (readonly [number, string])[];
  readonly paginate: (items: readonly MessageHeader[]) => MessageList;
  readonly messengerUtilities: FakeMessenger["messengerUtilities"];
  readonly folders: Omit<FakeMessenger["folders"], "onCreated" | "onRenamed" | "onMoved" | "onDeleted"> & {
    readonly onCreated: FakeEvent<[MailFolder]>;
    readonly onRenamed: FakeEvent<[MailFolder, MailFolder]>;
    readonly onMoved: FakeEvent<[MailFolder, MailFolder]>;
    readonly onDeleted: FakeEvent<[MailFolder]>;
  };
  readonly messages: Omit<
    FakeMessenger["messages"],
    "onNewMailReceived" | "onCopied" | "onMoved" | "onDeleted" | "onUpdated"
  > & {
    readonly onNewMailReceived: FakeEvent<[MailFolder, MessageList]>;
    readonly onCopied: FakeEvent<[MessageList, MessageList]>;
    readonly onMoved: FakeEvent<[MessageList, MessageList]>;
    readonly onDeleted: FakeEvent<[MessageList]>;
    readonly onUpdated: FakeEvent<[MessageHeader, Readonly<Record<string, unknown>>]>;
  };
  /** Change what a folder holds from now on. */
  readonly replace: (folderId: string, messages: readonly FakeMessage[]) => void;
  /** Change which folders there are from now on. */
  readonly setFolders: (folders: readonly MailFolder[]) => void;
}

/** A fake of the folders and messages, `messages` by folder id, served `pageSize` per page. */
export const fakeApi = ({
  folders,
  messages,
  pageSize = 2,
}: {
  readonly folders: readonly MailFolder[];
  readonly messages: Readonly<Record<string, readonly FakeMessage[]>>;
  readonly pageSize?: number;
}): FakeApi => {
  const lists = new Map<string, readonly (readonly MessageHeader[])[]>();
  let currentFolders = folders;
  const inFolders = new Map(Object.entries(messages));
  let nextList = 0;

  /** Pages after the first, kept under a new list id; null if there are none. */
  const keep = (rest: readonly (readonly MessageHeader[])[]): string | null => {
    if (rest.length === 0) return null;
    const id = `list${nextList++}`;
    lists.set(id, rest);
    return id;
  };

  const paginate = (items: readonly MessageHeader[]): MessageList => {
    const [first, ...rest] = chunk(items, pageSize);
    return { id: keep(rest), messages: first ?? [] };
  };

  const continueList = (id: string): Promise<MessageList> => {
    const [next, ...rest] = lists.get(id) ?? [];
    lists.delete(id);
    return Promise.resolve({ id: keep(rest), messages: next ?? [] });
  };

  const byId = (): ReadonlyMap<number, FakeMessage> =>
    new Map([...inFolders.values()].flat().map((message) => [message.id, message]));
  const textRequests: number[] = [];
  const getFull = (id: number, options: { readonly decrypt?: boolean } = {}): Promise<MessagePart> => {
    textRequests.push(id);
    const message = byId().get(id);
    if (!message || message.unreadable) return Promise.reject(new Error(`cannot read message ${id}`));
    if (message.encrypted && options.decrypt === false) return Promise.resolve(ENCRYPTED);
    return Promise.resolve(message.mime ?? mimeOf(message));
  };
  const fileRequests: (readonly [number, string])[] = [];
  const getAttachmentFile = (id: number, partName: string): Promise<Blob> => {
    fileRequests.push([id, partName]);
    const message = byId().get(id);
    const name = message?.attachments?.find((_, i) => attachmentPart(i) === partName);
    if (!message || name === undefined) return Promise.reject(new Error(`no part ${partName} in message ${id}`));
    return Promise.resolve(new Blob([message.files?.[name] ?? ""]));
  };

  const listed: string[] = [];
  return {
    replace: (folderId, list) => {
      inFolders.set(folderId, list);
    },
    setFolders: (list) => {
      currentFolders = list;
    },
    listed,
    textRequests,
    fileRequests,
    messengerUtilities: {
      convertToPlainText: (html) => Promise.resolve(html.replace(/<[^>]*>/g, " ").trim()),
    },
    paginate,
    folders: {
      query: () => Promise.resolve(currentFolders),
      onCreated: event(),
      onRenamed: event(),
      onMoved: event(),
      onDeleted: event(),
    },
    messages: {
      list: (folderId) => {
        listed.push(folderId);
        const inFolder = inFolders.get(folderId);
        return inFolder ? Promise.resolve(paginate(inFolder)) : Promise.reject(new Error(`no such folder ${folderId}`));
      },
      continueList,
      query: ({ folderId, headerMessageId }) =>
        Promise.resolve(
          paginate(
            (folderId === undefined ? [...inFolders.values()].flat() : (inFolders.get(folderId) ?? [])).filter(
              (message) => headerMessageId === undefined || message.headerMessageId === headerMessageId,
            ),
          ),
        ),
      get: (id) => Promise.resolve(byId().get(id) ?? null),
      getFull,
      getAttachmentFile,
      tags: { list: () => Promise.resolve([]), onCreated: event(), onUpdated: event(), onDeleted: event() },
      onNewMailReceived: event(),
      onCopied: event(),
      onMoved: event(),
      onDeleted: event(),
      onUpdated: event(),
    },
  };
};
