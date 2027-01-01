// SPDX-License-Identifier: AGPL-3.0-or-later
//
// User settings: which accounts and folders to leave out, and how Enter opens a result.
// `path` is a folder path without leading slash ("INBOX/Lists"), or "" for the
// whole account. An exclusion covers the folder and all its subfolders.
// `scope` is "search" (not indexed, never found) or "text" (found by its
// headers, but its message text is never read).

import { folderPath, type Place } from "./record.ts";

export const SETTINGS_KEY = "settings";
/**
 * Set in storage.session by the popup's Help and About links to the id of a settings page section:
 * the settings page scrolls to it, then clears it.
 */
export const SHOW_SECTION_KEY = "showSection";
export const SECTIONS = ["help", "about"] as const;
export type Section = (typeof SECTIONS)[number];

export const isSection = (value: unknown): value is Section => (SECTIONS as readonly unknown[]).includes(value);

export type Scope = "search" | "text";

export interface Exclusion {
  readonly accountId: string;
  readonly path: string;
  readonly scope: Scope;
}

/**
 * Where Enter and a click open a result: "folder" (show it in its folder),
 * "tab" or "window". Shift and Ctrl pick tab and window; see resolveOpenMode().
 */
export const OPEN_MODES = ["folder", "tab", "window"] as const;
export type OpenMode = (typeof OPEN_MODES)[number];

export interface Settings {
  readonly exclusions: readonly Exclusion[];
  readonly openMode: OpenMode;
}

const SCOPES: ReadonlySet<unknown> = new Set<Scope>(["search", "text"]);

export const isOpenMode = (value: unknown): value is OpenMode => (OPEN_MODES as readonly unknown[]).includes(value);

/**
 * The mode to open in when `requested` (from a modifier key, or null for none)
 * meets the user's default: the default without a modifier, and "folder" for
 * the modifier matching the default, so every mode stays one key away.
 */
export const resolveOpenMode = (requested: OpenMode | null, defaultMode: OpenMode = "folder"): OpenMode => {
  if (!requested) return defaultMode;
  return requested === defaultMode ? "folder" : requested;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** A stored exclusion in canonical form, or null if it is not one. */
const exclusionFrom = (value: unknown): Exclusion | null => {
  if (!isRecord(value)) return null;
  const { accountId, path, scope } = value;
  if (typeof accountId !== "string" || !SCOPES.has(scope)) return null;
  if (path != null && typeof path !== "string") return null;
  return { accountId, path: folderPath(path), scope: scope as Scope };
};

/** Settings in their canonical form, whatever was stored (or nothing). */
export const normalizeSettings = (raw?: unknown): Settings => {
  const stored = isRecord(raw) ? raw : {};
  const exclusions = Array.isArray(stored["exclusions"]) ? (stored["exclusions"] as readonly unknown[]) : [];
  const openMode = stored["openMode"];
  return {
    exclusions: exclusions.map(exclusionFrom).filter((exclusion) => exclusion !== null),
    openMode: isOpenMode(openMode) ? openMode : "folder",
  };
};

/** Whether two settings exclude the same: if so, the index need not change. */
export const sameExclusions = (a: Settings, b: Settings): boolean =>
  JSON.stringify(a.exclusions) === JSON.stringify(b.exclusions);

const covers = (exclusion: Exclusion, accountId: string | undefined, path: string): boolean =>
  exclusion.accountId === accountId &&
  (exclusion.path === "" || path === exclusion.path || path.startsWith(`${exclusion.path}/`));

/**
 * How a folder is excluded, its own exclusion or one it inherits:
 * "search", "text" or null. "search" wins over "text".
 */
export const exclusionOf = (settings: Settings, accountId: string | undefined, path: string): Scope | null => {
  const scopes = settings.exclusions
    .filter((exclusion) => covers(exclusion, accountId, folderPath(path)))
    .map((exclusion) => exclusion.scope);
  if (scopes.includes("search")) return "search";
  return scopes.length ? "text" : null;
};

const isOwnExclusion = (exclusion: Exclusion, accountId: string, path: string): boolean =>
  exclusion.accountId === accountId && exclusion.path === path;

/** The exclusion set on exactly this folder (or account, for path ""), not inherited. "search" wins over "text". */
export const ownExclusionOf = (settings: Settings, accountId: string, path: string): Scope | null => {
  const scopes = settings.exclusions
    .filter((exclusion) => isOwnExclusion(exclusion, accountId, folderPath(path)))
    .map((exclusion) => exclusion.scope);
  if (scopes.includes("search")) return "search";
  return scopes.length ? "text" : null;
};

/**
 * New settings with this folder's own exclusion of `scope` added or removed,
 * leaving one of the other scope as it is: turning Search off and on again
 * keeps a folder's Text off.
 */
export const withOwnScope = (
  settings: Settings,
  { accountId, path }: { readonly accountId: string; readonly path: string },
  scope: Scope,
  excluded: boolean,
): Settings => {
  const target = folderPath(path);
  const others = settings.exclusions.filter(
    (exclusion) => !(isOwnExclusion(exclusion, accountId, target) && exclusion.scope === scope),
  );
  return { ...settings, exclusions: excluded ? [...others, { accountId, path: target, scope }] : others };
};

/** New settings with this folder's own exclusion set to `scope`, or removed for null. */
export const withExclusion = (settings: Settings, accountId: string, path: string, scope: Scope | null): Settings => {
  const target = folderPath(path);
  const others = settings.exclusions.filter((exclusion) => !isOwnExclusion(exclusion, accountId, target));
  return { ...settings, exclusions: scope ? [...others, { accountId, path: target, scope }] : others };
};

/** Whether messages of a record's folder are indexed at all, and whether their text is read. */
export const isSearched = (settings: Settings, place: Place): boolean =>
  exclusionOf(settings, place.accountId, place.folder) !== "search";
export const isTextRead = (settings: Settings, place: Place): boolean =>
  exclusionOf(settings, place.accountId, place.folder) === null;
