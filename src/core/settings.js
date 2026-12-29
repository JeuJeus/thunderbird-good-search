// SPDX-License-Identifier: AGPL-3.0-or-later
//
// User settings: which accounts and folders to leave out, and how Enter opens a result.
//   {exclusions: [{accountId, path, scope}], openMode}
// `path` is a folder path without leading slash ("INBOX/Lists"), or "" for the
// whole account. An exclusion covers the folder and all its subfolders.
// `scope` is "search" (not indexed, never found) or "text" (found by its
// headers, but its message text is never read).

import { folderPath } from "./record.js";

export const SETTINGS_KEY = "settings";

const SCOPES = new Set(["search", "text"]);

/**
 * Where Enter and a click open a result: "folder" (show it in its folder),
 * "tab" or "window". Shift and Ctrl pick tab and window; see resolveOpenMode().
 */
export const OPEN_MODES = ["folder", "tab", "window"];

/**
 * The mode to open in when `requested` (from a modifier key, or null for none)
 * meets the user's default: the default without a modifier, and "folder" for
 * the modifier matching the default, so every mode stays one key away.
 */
export const resolveOpenMode = (requested, defaultMode = "folder") => {
  if (!requested) return defaultMode;
  return requested === defaultMode ? "folder" : requested;
};

const isValidExclusion = (exclusion) =>
  exclusion &&
  typeof exclusion.accountId === "string" &&
  (exclusion.path == null || typeof exclusion.path === "string") &&
  SCOPES.has(exclusion.scope);

/** Settings in their canonical form, whatever was stored (or nothing). */
export const normalizeSettings = (raw) => ({
  exclusions: (Array.isArray(raw?.exclusions) ? raw.exclusions : [])
    .filter(isValidExclusion)
    .map(({ accountId, path, scope }) => ({ accountId, path: folderPath(path), scope })),
  openMode: OPEN_MODES.includes(raw?.openMode) ? raw.openMode : "folder",
});

/** Whether two settings exclude the same: if so, the index need not change. */
export const sameExclusions = (a, b) => JSON.stringify(a.exclusions) === JSON.stringify(b.exclusions);

const covers = (exclusion, accountId, path) =>
  exclusion.accountId === accountId &&
  (exclusion.path === "" || path === exclusion.path || path.startsWith(`${exclusion.path}/`));

/**
 * How a folder is excluded, its own exclusion or one it inherits:
 * "search", "text" or null. "search" wins over "text".
 */
export const exclusionOf = (settings, accountId, path) => {
  const target = folderPath(path);
  let result = null;
  for (const exclusion of settings.exclusions) {
    if (!covers(exclusion, accountId, target)) continue;
    if (exclusion.scope === "search") return "search";
    result = "text";
  }
  return result;
};

/** The exclusion set on exactly this folder (or account, for path ""), not inherited. */
export const ownExclusionOf = (settings, accountId, path) =>
  settings.exclusions.find((exclusion) => isOwnExclusion(exclusion, accountId, folderPath(path)))?.scope ?? null;

const isOwnExclusion = (exclusion, accountId, path) => exclusion.accountId === accountId && exclusion.path === path;

/** New settings with this folder's own exclusion set to `scope`, or removed for null. */
export const withExclusion = (settings, accountId, path, scope) => {
  const target = folderPath(path);
  const others = settings.exclusions.filter((exclusion) => !isOwnExclusion(exclusion, accountId, target));
  return { ...settings, exclusions: scope ? [...others, { accountId, path: target, scope }] : others };
};

/** Whether messages of a record's folder are indexed at all, and whether their text is read. */
export const isSearched = (settings, record) => exclusionOf(settings, record.accountId, record.folder) !== "search";
export const isTextRead = (settings, record) => exclusionOf(settings, record.accountId, record.folder) === null;
