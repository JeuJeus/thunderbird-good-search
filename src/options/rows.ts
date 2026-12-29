// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The rows of the options page: every account and its folders, each with the
// state of its two switches ("searched", "text read").

import { exclusionOf, ownExclusionOf, withExclusion, type Scope, type Settings } from "../core/settings.ts";
import { folderPath } from "../core/record.ts";
import { lookup } from "../core/lookup.ts";
import type { MailAccount, MailFolder } from "../thunderbird.ts";

const ACCOUNT_TYPES: Readonly<Record<string, string>> = {
  imap: "IMAP",
  pop3: "POP3",
  nntp: "News",
  ews: "Exchange",
  none: "Local",
  rss: "Feeds",
};
/** Account types whose mail lives on a server: reading text downloads what is not stored offline. */
const REMOTE_TYPES: ReadonlySet<string> = new Set(["imap", "nntp", "ews"]);

export interface AccountType {
  readonly label: string;
  readonly remote: boolean;
}

/** How to label an account's type, or null for an unknown or missing type. */
export const accountTypeOf = (type: string | undefined): AccountType | null => {
  const label = type === undefined ? undefined : lookup(ACCOUNT_TYPES, type);
  return label && type ? { label, remote: REMOTE_TYPES.has(type) } : null;
};

/** Identifies a row across renders, e.g. to remember which ones are expanded. */
export const rowKey = (accountId: string, path: string): string => `${accountId}\u0000${path}`;

/** One account (path "") or folder. `searched`/`textRead` are the effective states. */
export interface Row {
  readonly key: string;
  readonly accountId: string;
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly type?: string;
  /** The exclusion set on this row itself. */
  readonly own: Scope | null;
  readonly hasChildren: boolean;
  readonly searched: boolean;
  readonly textRead: boolean;
  /** An exclusion of a parent decides the switch: the row cannot change it. */
  readonly searchLocked: boolean;
  readonly textLocked: boolean;
}

/** A row's switch. */
export type Switch = "searched" | "textRead";

const subFoldersOf = (account: MailAccount): readonly MailFolder[] =>
  account.rootFolder?.subFolders ?? account.folders ?? [];

interface RowPlace {
  readonly accountId: string;
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly type?: string | undefined;
}

/** The row of one account or folder. */
const rowOf = (settings: Settings, { accountId, path, name, depth, type }: RowPlace, hasChildren: boolean): Row => {
  const effective = exclusionOf(settings, accountId, path);
  const own = ownExclusionOf(settings, accountId, path);
  return {
    key: rowKey(accountId, path),
    accountId,
    path,
    name,
    depth,
    ...(type ? { type } : {}),
    own,
    hasChildren,
    searched: effective !== "search",
    textRead: effective === null,
    searchLocked: effective === "search" && own !== "search",
    textLocked: effective === "search" || (effective === "text" && own !== "text"),
  };
};

/** The rows of `folders` and everything inside them, at `depth` and below. */
const folderRows = (
  settings: Settings,
  accountId: string,
  folders: readonly MailFolder[],
  depth: number,
): readonly Row[] =>
  folders.flatMap((folder) => {
    const children = folder.subFolders ?? [];
    const place = { accountId, path: folderPath(folder.path), name: folder.name ?? folder.path, depth };
    return [rowOf(settings, place, children.length > 0), ...folderRows(settings, accountId, children, depth + 1)];
  });

/** One row per account (path "") and folder, in tree order. */
export const rowsOf = (accounts: readonly MailAccount[], settings: Settings): readonly Row[] =>
  accounts.flatMap((account) => {
    const folders = subFoldersOf(account);
    const place = { accountId: account.id, path: "", name: account.name, depth: 0, type: account.type };
    return [rowOf(settings, place, folders.length > 0), ...folderRows(settings, account.id, folders, 1)];
  });

const isInside = (row: Row, parent: Row): boolean =>
  row.accountId === parent.accountId &&
  row !== parent &&
  (parent.path === "" ? row.path !== "" : row.path.startsWith(`${parent.path}/`));

/** The keys of a row's ancestors: its account, then each parent folder. */
const ancestorKeys = (row: Row): readonly string[] => {
  if (row.path === "") return [];
  const parts = row.path.split("/");
  return [
    rowKey(row.accountId, ""),
    ...parts.slice(0, -1).map((_, i) => rowKey(row.accountId, parts.slice(0, i + 1).join("/"))),
  ];
};

/** The rows to show: those whose ancestors are all in `expanded`. Collapsed (empty) shows only accounts. */
export const visibleRows = (rows: readonly Row[], expanded: ReadonlySet<string>): readonly Row[] =>
  rows.filter((row) => ancestorKeys(row).every((key) => expanded.has(key)));

/** How many folders inside `row` have an exclusion of their own: shown while it is collapsed. */
export const exclusionsInside = (rows: readonly Row[], row: Row): number =>
  rows.filter((other) => other.own && isInside(other, row)).length;

/** The exclusion scope that turning off each switch sets. */
const SCOPE_OF_SWITCH: Readonly<Record<Switch, Scope>> = { searched: "search", textRead: "text" };

/** The settings after flipping a row's switch to `on`. */
export const toggled = (settings: Settings, row: Row, which: Switch, on: boolean): Settings =>
  withExclusion(settings, row.accountId, row.path, on ? null : SCOPE_OF_SWITCH[which]);
