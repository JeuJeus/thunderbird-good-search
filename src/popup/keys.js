// SPDX-License-Identifier: AGPL-3.0-or-later

const PAGE = 10;

const CTRL_MOVES = { n: 1, j: 1, p: -1, k: -1 };
const PLAIN_MOVES = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE };

import { resolveOpenMode } from "../core/settings.js";

const SUGGESTION_MOVES = { ArrowDown: 1, ArrowUp: -1 };

const move = (delta) => ({ type: "move", delta });

const plainMove = ({ key, ctrlKey, altKey, metaKey }) =>
  Object.hasOwn(PLAIN_MOVES, key) && !ctrlKey && !altKey && !metaKey ? move(PLAIN_MOVES[key]) : null;

const ctrlMove = ({ key, ctrlKey, altKey, metaKey }) => {
  const chord = key.toLowerCase();
  return ctrlKey && !altKey && !metaKey && Object.hasOwn(CTRL_MOVES, chord) ? move(CTRL_MOVES[chord]) : null;
};

/** The open mode a modifier asks for: Ctrl/Cmd a window, Shift a tab; null without one. */
const requestedMode = ({ ctrlKey, metaKey, shiftKey }) => {
  if (ctrlKey || metaKey) return "window";
  return shiftKey ? "tab" : null;
};

const enterOpen = (event, openMode) =>
  event.key === "Enter" ? { type: "open", mode: resolveOpenMode(requestedMode(event), openMode) } : null;

const escapeClose = ({ key }) => (key === "Escape" ? { type: "close" } : null);

// Suggestions: Tab takes the highlighted one, Alt+arrows move the highlight.
const tabComplete = ({ key, shiftKey, ctrlKey, altKey, metaKey }) =>
  key === "Tab" && !shiftKey && !ctrlKey && !altKey && !metaKey ? { type: "complete" } : null;

const altSuggestion = ({ key, ctrlKey, altKey, metaKey }) =>
  altKey && !ctrlKey && !metaKey && Object.hasOwn(SUGGESTION_MOVES, key)
    ? { type: "suggestion", delta: SUGGESTION_MOVES[key] }
    : null;

/** Tried in order: the first that gives an action wins. */
const KEY_RULES = [plainMove, ctrlMove, enterOpen, escapeClose, tabComplete, altSuggestion];

/**
 * Map a keydown event to a popup action, or null to let the input handle it.
 * Enter opens in `openMode` (the user's default); Shift+Enter in a tab,
 * Ctrl+Enter in a window, or in the folder when that is the default.
 */
export const actionForKey = (event, openMode = "folder") => {
  for (const rule of KEY_RULES) {
    const action = rule(event, openMode);
    if (action) return action;
  }
  return null;
};

/** The selection after moving by `delta` in a list of `count` items; -1 for an empty list. */
export const moveSelection = (current, delta, count) =>
  count === 0 ? -1 : Math.min(count - 1, Math.max(0, current + delta));
