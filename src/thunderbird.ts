// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The part of Thunderbird's MailExtension API (`messenger`) that the add-on
// uses, as Thunderbird 140 documents it. Hand-written: the published types
// (@types/thunderbird-webext-browser) stop at Thunderbird 127. Tests pass fakes
// of these interfaces.

/** An event: listeners are added, and removed with the same function. */
export interface Listenable<Listener> {
  readonly addListener: (listener: Listener) => void;
  readonly removeListener?: (listener: Listener) => void;
}

export interface MailFolder {
  readonly id: string;
  readonly accountId: string;
  readonly path: string;
  readonly name?: string;
  readonly specialUse?: readonly string[];
  readonly isRoot?: boolean;
  readonly isVirtual?: boolean;
  readonly isTag?: boolean;
  readonly isUnified?: boolean;
  readonly subFolders?: readonly MailFolder[];
}

export interface MessageHeader {
  readonly id: number;
  readonly headerMessageId?: string;
  readonly subject?: string;
  readonly author?: string;
  readonly recipients?: readonly string[];
  readonly ccList?: readonly string[];
  readonly bccList?: readonly string[];
  readonly date?: Date | string | number;
  readonly read?: boolean;
  readonly flagged?: boolean;
  readonly tags?: readonly string[];
  readonly headersOnly?: boolean;
  readonly folder?: MailFolder;
}

/** A page of messages; `id` is set while more pages follow (messages.continueList). */
export interface MessageList {
  readonly id: string | null;
  readonly messages: readonly MessageHeader[];
}

/** A MIME part as messages.getFull returns it. */
export interface MessagePart {
  readonly contentType?: string;
  readonly name?: string;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, readonly string[]>>;
  readonly parts?: readonly MessagePart[];
  /** Where the part sits in the message, e.g. "1.2": what getAttachmentFile takes. */
  readonly partName?: string;
  /** Its size in bytes, as Thunderbird reports it. */
  readonly size?: number;
  /** On the root part: "none", "skipped", "success" or "fail". */
  readonly decryptionStatus?: string;
}

export interface MailAccount {
  readonly id: string;
  readonly name: string;
  readonly type?: string;
  readonly rootFolder?: MailFolder;
  readonly folders?: readonly MailFolder[];
}

export interface MessageTag {
  readonly key: string;
  readonly tag: string;
  readonly color: string;
}

export interface WindowInfo {
  readonly id?: number;
  readonly left?: number;
  readonly top?: number;
  readonly width?: number;
  readonly height?: number;
}

export interface MailTab {
  readonly id: number;
  readonly active: boolean;
}

export interface MessageSender {
  readonly id?: string;
}

export interface Port {
  readonly name: string;
  readonly sender?: MessageSender;
  readonly postMessage: (message: unknown) => void;
  readonly onMessage: Listenable<(message: unknown) => void | Promise<void>>;
  readonly onDisconnect: Listenable<() => void | Promise<void>>;
}

/** The fields of a new message that the add-on fills in. */
export interface ComposeDetails {
  readonly to?: readonly string[];
  readonly subject?: string;
  readonly plainTextBody?: string;
  readonly isPlainText?: boolean;
}

export interface StorageArea {
  readonly get: (keys?: string | readonly string[] | null) => Promise<Readonly<Record<string, unknown>>>;
  readonly set: (items: Readonly<Record<string, unknown>>) => Promise<void>;
}

export interface StorageChange {
  readonly oldValue?: unknown;
  readonly newValue?: unknown;
}

export interface Command {
  readonly name?: string;
  readonly shortcut?: string;
  readonly description?: string;
}

/** Icons by size in px. */
export type ImageDataSet = Readonly<Record<string, ImageData>>;

export interface Messenger {
  readonly accounts: {
    readonly list: (includeSubFolders?: boolean) => Promise<readonly MailAccount[]>;
    readonly onCreated: Listenable<() => void | Promise<void>>;
    readonly onUpdated: Listenable<() => void | Promise<void>>;
    readonly onDeleted: Listenable<() => void | Promise<void>>;
  };
  readonly folders: {
    readonly query: (query: Readonly<Record<string, unknown>>) => Promise<readonly MailFolder[]>;
    readonly onCreated: Listenable<(created: MailFolder) => void | Promise<void>>;
    readonly onRenamed: Listenable<(original: MailFolder, renamed: MailFolder) => void | Promise<void>>;
    readonly onMoved: Listenable<(original: MailFolder, moved: MailFolder) => void | Promise<void>>;
    readonly onDeleted: Listenable<(deleted: MailFolder) => void | Promise<void>>;
  };
  readonly messages: {
    readonly list: (folderId: string) => Promise<MessageList>;
    readonly continueList: (messageListId: string) => Promise<MessageList>;
    readonly query: (query: { readonly folderId?: string; readonly headerMessageId?: string }) => Promise<MessageList>;
    readonly get: (messageId: number) => Promise<MessageHeader | null>;
    readonly getFull: (messageId: number, options?: { readonly decrypt?: boolean }) => Promise<MessagePart>;
    readonly getAttachmentFile: (messageId: number, partName: string) => Promise<Blob>;
    readonly tags: {
      readonly list: () => Promise<readonly MessageTag[]>;
      readonly onCreated: Listenable<() => void | Promise<void>>;
      readonly onUpdated: Listenable<() => void | Promise<void>>;
      readonly onDeleted: Listenable<() => void | Promise<void>>;
    };
    readonly onNewMailReceived: Listenable<(folder: MailFolder, messages: MessageList) => void | Promise<void>>;
    readonly onCopied: Listenable<(original: MessageList, copied: MessageList) => void | Promise<void>>;
    readonly onMoved: Listenable<(original: MessageList, moved: MessageList) => void | Promise<void>>;
    readonly onDeleted: Listenable<(messages: MessageList) => void | Promise<void>>;
    readonly onUpdated: Listenable<
      (message: MessageHeader, changedProperties: Readonly<Record<string, unknown>>) => void | Promise<void>
    >;
  };
  readonly messageDisplay: {
    readonly open: (properties: {
      readonly messageId: number;
      readonly location: string;
      readonly active: boolean;
      readonly windowId?: number;
    }) => Promise<unknown>;
  };
  readonly messengerUtilities: {
    readonly convertToPlainText: (body: string) => Promise<string>;
  };
  readonly compose: {
    /** Opens a new message to write; needs no permission of its own. */
    readonly beginNew: (details: ComposeDetails) => Promise<unknown>;
  };
  readonly mailTabs: {
    readonly query: (query: {
      readonly windowId?: number;
      readonly currentWindow?: boolean;
    }) => Promise<readonly MailTab[]>;
    readonly setSelectedMessages: (tabId: number, messageIds: readonly number[]) => Promise<void>;
  };
  readonly tabs: {
    readonly update: (tabId: number, properties: { readonly active: boolean }) => Promise<unknown>;
  };
  readonly windows: {
    readonly create: (properties: Readonly<Record<string, unknown>>) => Promise<WindowInfo>;
    readonly remove: (windowId: number) => Promise<void>;
    readonly update?: (windowId: number, properties: { readonly focused: boolean }) => Promise<unknown>;
    readonly getLastFocused: (filter: { readonly windowTypes: readonly string[] }) => Promise<WindowInfo>;
    readonly onRemoved: Listenable<(windowId: number) => void | Promise<void>>;
    readonly onFocusChanged: Listenable<(windowId: number) => void | Promise<void>>;
    /** Opens a web link in the system's default browser. */
    readonly openDefaultBrowser?: (url: string) => Promise<void>;
  };
  readonly action: {
    readonly setIcon: (details: { readonly path?: string; readonly imageData?: ImageDataSet }) => Promise<void>;
    readonly setTitle: (details: { readonly title: string }) => Promise<void>;
    readonly onClicked: Listenable<() => void | Promise<void>>;
  };
  readonly commands: {
    readonly getAll: () => Promise<readonly Command[]>;
    readonly openShortcutSettings?: () => Promise<void>;
    readonly onCommand: Listenable<(command: string) => void | Promise<void>>;
    readonly onChanged?: Listenable<() => void | Promise<void>>;
  };
  readonly runtime: {
    readonly id: string;
    readonly getURL: (path: string) => string;
    readonly getManifest: () => { readonly version: string };
    readonly getBrowserInfo: () => Promise<{ readonly version: string }>;
    readonly getPlatformInfo: () => Promise<{ readonly os: string; readonly arch: string }>;
    readonly connect: (info: { readonly name: string }) => Port;
    readonly sendMessage: (message: unknown) => Promise<unknown>;
    readonly openOptionsPage: () => Promise<void>;
    readonly onConnect: Listenable<(port: Port) => void | Promise<void>>;
    readonly onMessage: Listenable<(message: unknown, sender: MessageSender) => unknown>;
  };
  readonly storage: {
    readonly local: StorageArea;
    readonly session?: StorageArea;
    readonly onChanged: Listenable<
      (changes: Readonly<Record<string, StorageChange>>, area: string) => void | Promise<void>
    >;
  };
}

declare global {
  // The MailExtension namespaces: `messenger` in Thunderbird, `browser` as its alias.
  var messenger: Messenger | undefined;
  var browser: Messenger | undefined;
}

/** The API in an extension page or the background script. */
export const messengerApi = (): Messenger => {
  const api = globalThis.messenger ?? globalThis.browser;
  if (!api) throw new Error("Not running as a Thunderbird extension: no messenger API");
  return api;
};
