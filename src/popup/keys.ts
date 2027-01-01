// SPDX-License-Identifier: AGPL-3.0-or-later

import { resolveOpenMode, type OpenMode } from "../core/settings.ts";
import { lookup } from "../core/lookup.ts";

const PAGE = 10;

const CTRL_MOVES: Readonly<Record<string, number>> = { n: 1, j: 1, p: -1, k: -1 };
const PLAIN_MOVES: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE };
const SUGGESTION_MOVES: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

/** The parts of a keydown event that decide the action. */
export interface KeyPress {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  /** The physical key ("KeyS"), where known. */
  readonly code?: string;
}

/** What a key does in the popup. */
export type KeyAction =
  | { readonly type: "move"; readonly delta: number }
  | { readonly type: "open"; readonly mode: OpenMode }
  | { readonly type: "close" }
  | { readonly type: "complete" }
  | { readonly type: "suggestion"; readonly delta: number }
  /** Alt+S: the next sort. */
  | { readonly type: "sort" };

const move = (delta: number | undefined): KeyAction | null => (delta === undefined ? null : { type: "move", delta });

const plainMove = ({ key, ctrlKey, altKey, metaKey }: KeyPress): KeyAction | null =>
  !ctrlKey && !altKey && !metaKey ? move(lookup(PLAIN_MOVES, key)) : null;

const ctrlMove = ({ key, ctrlKey, altKey, metaKey }: KeyPress): KeyAction | null =>
  ctrlKey && !altKey && !metaKey ? move(lookup(CTRL_MOVES, key.toLowerCase())) : null;

/** The open mode a modifier asks for: Ctrl/Cmd a window, Shift a tab; null without one. */
const requestedMode = ({ ctrlKey, metaKey, shiftKey }: KeyPress): OpenMode | null => {
  if (ctrlKey || metaKey) return "window";
  return shiftKey ? "tab" : null;
};

const enterOpen = (event: KeyPress, openMode: OpenMode): KeyAction | null =>
  event.key === "Enter" ? { type: "open", mode: resolveOpenMode(requestedMode(event), openMode) } : null;

const escapeClose = ({ key }: KeyPress): KeyAction | null => (key === "Escape" ? { type: "close" } : null);

// Suggestions: Tab takes the highlighted one, Alt+arrows move the highlight.
const tabComplete = ({ key, shiftKey, ctrlKey, altKey, metaKey }: KeyPress): KeyAction | null =>
  key === "Tab" && !shiftKey && !ctrlKey && !altKey && !metaKey ? { type: "complete" } : null;

const altSuggestion = ({ key, ctrlKey, altKey, metaKey }: KeyPress): KeyAction | null => {
  const delta = altKey && !ctrlKey && !metaKey ? lookup(SUGGESTION_MOVES, key) : undefined;
  return delta === undefined ? null : { type: "suggestion", delta };
};

const LETTER = /^[a-z]$/i;

// The letter typed; where Alt makes it another character (macOS: Alt+S is ß), the physical key.
const altSort = ({ key, code, ctrlKey, altKey, metaKey, shiftKey }: KeyPress): KeyAction | null => {
  if (!altKey || ctrlKey || metaKey || shiftKey) return null;
  const letter = LETTER.test(key) || !code?.startsWith("Key") ? key : code.slice("Key".length);
  return letter.toLowerCase() === "s" ? { type: "sort" } : null;
};

/** Tried in order: the first that gives an action wins. */
const KEY_RULES: readonly ((event: KeyPress, openMode: OpenMode) => KeyAction | null)[] = [
  plainMove,
  ctrlMove,
  enterOpen,
  escapeClose,
  tabComplete,
  altSuggestion,
  altSort,
];

/**
 * Map a keydown event to a popup action, or null to let the input handle it.
 * Enter opens in `openMode` (the user's default); Shift+Enter in a tab,
 * Ctrl+Enter in a window, or in the folder when that is the default.
 */
export const actionForKey = (event: KeyPress, openMode: OpenMode = "folder"): KeyAction | null =>
  KEY_RULES.reduce<KeyAction | null>((action, rule) => action ?? rule(event, openMode), null);

/** The selection after moving by `delta` in a list of `count` items; -1 for an empty list. */
export const moveSelection = (current: number, delta: number, count: number): number =>
  count === 0 ? -1 : Math.min(count - 1, Math.max(0, current + delta));

/**
 * Whether a key starts a peek: Ctrl alone, held (see popup.ts). Other keys
 * with it, like Ctrl+J or Ctrl+Enter, keep their meaning.
 */
export const isPeekKey = ({ key, shiftKey, altKey, metaKey }: KeyPress): boolean =>
  key === "Control" && !shiftKey && !altKey && !metaKey;
