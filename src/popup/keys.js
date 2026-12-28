// SPDX-License-Identifier: AGPL-3.0-or-later

const PAGE = 10;

const CTRL_MOVES = { n: 1, j: 1, p: -1, k: -1 };
const PLAIN_MOVES = { ArrowDown: 1, ArrowUp: -1, PageDown: PAGE, PageUp: -PAGE };

import { resolveOpenMode } from "../core/settings.js";

/**
 * Map a keydown event to a popup action, or null to let the input handle it.
 * Enter opens in `openMode` (the user's default); Shift+Enter in a tab,
 * Ctrl+Enter in a window, or in the folder when that is the default.
 */
export const actionForKey = ({ key, ctrlKey, shiftKey, altKey, metaKey }, openMode = "folder") => {
  if (key in PLAIN_MOVES && !ctrlKey && !altKey && !metaKey) return { type: "move", delta: PLAIN_MOVES[key] };
  if (ctrlKey && !altKey && !metaKey && key.toLowerCase() in CTRL_MOVES) {
    return { type: "move", delta: CTRL_MOVES[key.toLowerCase()] };
  }
  if (key === "Enter") {
    const requested = ctrlKey || metaKey ? "window" : shiftKey ? "tab" : null;
    return { type: "open", mode: resolveOpenMode(requested, openMode) };
  }
  if (key === "Escape") return { type: "close" };
  // Suggestions: Tab takes the highlighted one, Alt+arrows move the highlight.
  if (key === "Tab" && !shiftKey && !ctrlKey && !altKey && !metaKey) return { type: "complete" };
  if (altKey && !ctrlKey && !metaKey && (key === "ArrowDown" || key === "ArrowUp")) {
    return { type: "suggestion", delta: key === "ArrowDown" ? 1 : -1 };
  }
  return null;
};

/** The selection after moving by `delta` in a list of `count` items; -1 for an empty list. */
export const moveSelection = (current, delta, count) =>
  count === 0 ? -1 : Math.min(count - 1, Math.max(0, current + delta));
