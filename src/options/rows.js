// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The rows of the options page: every account and its folders, each with the
// state of its two switches ("searched", "text read").

import { exclusionOf, ownExclusionOf, withExclusion } from "../core/settings.js";
import { folderPath } from "../core/record.js";

const ACCOUNT_TYPES = {
  imap: "IMAP",
  pop3: "POP3",
  nntp: "News",
  ews: "Exchange",
  none: "Local",
  rss: "Feeds",
};
/** Account types whose mail lives on a server: reading text downloads what is not stored offline. */
const REMOTE_TYPES = new Set(["imap", "nntp", "ews"]);

/** How to label an account's type: `{label, remote}`, or null for an unknown or missing type. */
export const accountTypeOf = (type) =>
  ACCOUNT_TYPES[type] ? { label: ACCOUNT_TYPES[type], remote: REMOTE_TYPES.has(type) } : null;

/** Identifies a row across renders, e.g. to remember which ones are expanded. */
export const rowKey = (accountId, path) => `${accountId}\u0000${path}`;

const subFoldersOf = (account) => account.rootFolder?.subFolders ?? account.folders ?? [];

/**
 * One row per account (path "") and folder, in tree order.
 * `searched`/`textRead` are the effective states; `*Locked` is true where an
 * exclusion of a parent decides them, so the row cannot change them.
 */
export const rowsOf = (accounts, settings) =>
  accounts.flatMap((account) => {
    const folders = subFoldersOf(account);
    const place = { accountId: account.id, path: "", name: account.name, depth: 0, type: account.type };
    return [rowOf(settings, place, folders.length > 0), ...folderRows(settings, account.id, folders, 1)];
  });

/** The rows of `folders` and everything inside them, at `depth` and below. */
const folderRows = (settings, accountId, folders, depth) =>
  folders.flatMap((folder) => {
    const children = folder.subFolders ?? [];
    const place = { accountId, path: folderPath(folder.path), name: folder.name, depth };
    return [rowOf(settings, place, children.length > 0), ...folderRows(settings, accountId, children, depth + 1)];
  });

/** The row of one account or folder (`place`: {accountId, path, name, depth, type?}). */
const rowOf = (settings, { accountId, path, name, depth, type }, hasChildren) => {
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

const isInside = (row, parent) =>
  row.accountId === parent.accountId &&
  row !== parent &&
  (parent.path === "" ? row.path !== "" : row.path.startsWith(`${parent.path}/`));

/** The keys of a row's ancestors: its account, then each parent folder. */
const ancestorKeys = (row) => {
  if (row.path === "") return [];
  const parts = row.path.split("/");
  return [
    rowKey(row.accountId, ""),
    ...parts.slice(0, -1).map((_, i) => rowKey(row.accountId, parts.slice(0, i + 1).join("/"))),
  ];
};

/** The rows to show: those whose ancestors are all in `expanded`. Collapsed (empty) shows only accounts. */
export const visibleRows = (rows, expanded) =>
  rows.filter((row) => ancestorKeys(row).every((key) => expanded.has(key)));

/** How many folders inside `row` have an exclusion of their own: shown while it is collapsed. */
export const exclusionsInside = (rows, row) => rows.filter((other) => other.own && isInside(other, row)).length;

/** The exclusion scope that turning off each switch sets. */
const SCOPE_OF_SWITCH = { searched: "search", textRead: "text" };

/** The settings after flipping a row's switch ("searched" or "textRead") to `on`. */
export const toggled = (settings, row, which, on) =>
  withExclusion(settings, row.accountId, row.path, on ? null : SCOPE_OF_SWITCH[which]);
